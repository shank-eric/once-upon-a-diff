/*
 * Launches an agent for a card in one call: the preflight, the run's start and the brief the editor hands to its Agent call
 * (`once-upon dispatch`). The run is what takes the card (ADR-29): the registry keeps its own refusals (one open author per
 * card, a critic needs a branch...) and they are not copied here, so a refused start writes nothing. No CLI types, and nothing
 * written but the backlog and agents events: the author makes its own worktree.
 */
import { readLogText } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { worktreeProblem } from '@once-upon-a-diff/state/queues/backlog/worktree-check';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { namedByRuns, runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { readSettings, repoSettings, shipsByPr } from '@once-upon-a-diff/foundation/settings';
import { checkoutFor, checkoutRoot, remoteNamed } from '@once-upon-a-diff/foundation/repos';
import {
  forgetMissingWorktree,
  hasLocalBranch,
  parseWorktreeEntries,
  remoteUrl,
  worktreeAdd,
  worktreeList,
} from '@once-upon-a-diff/adapters/git';
import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { LAUNCH, agentCall, namesUiWork, renderBrief, type Shape } from './briefs.ts';
import { defaultBranch, flat, mainCheckout, workPaths } from './checkout.ts';
import { roundBaseOf, type RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';
import { startRun, type RunIo } from './start-run.ts';
import { keepsApproval } from '@once-upon-a-diff/state/records/agents/ledger';
import {
  attachedTo,
  isDropped,
  isLanded,
  isOnHold,
} from '@once-upon-a-diff/state/queues/backlog/card-state';

/** The roles `dispatch` takes: a run's own roles, and the fan-out chapter writer and finisher (runs of the storyteller role). */
export const DISPATCH_ROLES = [
  'author',
  'fixer',
  'critic',
  'storyteller',
  'helper',
  'research',
  'writer',
  'finisher',
] as const;
export type DispatchRole = (typeof DISPATCH_ROLES)[number];

export interface DispatchInput {
  card: string;
  role: DispatchRole;
  /** the folder dispatch runs in: any checkout or worktree of the repo */
  cwd: string;
  /** the launching (editor's) session, and its first 8 unless `sid` says */
  session?: string | null;
  sid?: string | null;
  name?: string | null;
  /** for a card with no branch: the branch it is stamped with */
  branch?: string | null;
  task?: string | null;
  check?: string | null;
  /** an author that only plans, or builds from a planner's notes file */
  plan?: boolean;
  fromNotes?: string | null;
  /** the base the critic's diff and the story run from; a critic or storyteller of a card's later round defaults to `origin/<branch>` (its sha), else the default branch */
  base?: string | null;
  findingsFrom?: string | null;
  /** a critic's findings file */
  out?: string | null;
  fanOut?: boolean;
  /** a fixer fixing a failed deploy: its code-changing amend keeps the card's approval */
  deployFix?: boolean;
  conflictFix?: boolean;
  rebase?: boolean;
  /** a critic's brief only: the commit the card's story was approved for, named when the latest fix was a conflict fix */
  approvedSha?: string;
  /** launch as general-purpose (the lean type is not installed, or the profile wants it): the brief carries the type's standing rules */
  general?: boolean;
  /** add the screenshot step to the brief even when the card names no UI work */
  look?: boolean;
  dir?: string | null;
  key?: string | null;
  story?: string | null;
  failed?: string | null;
  by?: string | null;
}

export interface Dispatched {
  name: string;
  role: DispatchRole;
  subagentType: string;
  model: string;
  effort: string;
  description: string;
  prompt: string;
  run: string;
  /** a critic or storyteller of the card's second round or later: the pushed tip it starts from, unless `base` was typed */
  round: RoundBase | null;
}

/** The standing rules of a lean agent type: its definition's body, in this checkout's agents/ folder (the once-upon repo's). */
const AGENTS_DIR = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'agents');
function agentRules(type: string): string | null {
  const file = readLogText(path.join(AGENTS_DIR, `${type}.md`));
  const body = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(file)?.[1] ?? '';
  return body.trim() || null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** The run's role on the board: a writer and a finisher are storytellers. */
const runRole = (role: DispatchRole): string =>
  role === 'writer' || role === 'finisher' ? 'storyteller' : role;

const localDate = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

type Item = ReturnType<BacklogStore['items']>[number];
type RunStart = Parameters<typeof startRun>[1];

/** A text that is there, or undefined: what the brief takes for an optional part. */
const optional = (value: unknown): string | undefined => text(value) ?? undefined;

/** The shape of a launch: its role and the author's two shapes, a plan and a build. */
function refuseBadShape(input: DispatchInput): void {
  if (!DISPATCH_ROLES.includes(input.role)) {
    throw new Error(`the role must be one of ${DISPATCH_ROLES.join(', ')}`);
  }
  if (input.plan && input.fromNotes) {
    throw new Error('--plan and --from-notes are two shapes of an author: pass one');
  }
  if ((input.plan || input.fromNotes) && input.role !== 'author') {
    throw new Error('--plan and --from-notes are for --role author');
  }
  refuseKeepFlags(input);
}

function refuseKeepFlags(input: DispatchInput): void {
  if (keepsApproval(input) && input.role !== 'fixer') {
    throw new Error('--rebase, --conflict-fix and --deploy-fix are for --role fixer');
  }
}

/** The roles that build, review or tell code: a research card takes none. */
const CODE_ROLES: DispatchRole[] = [
  'author',
  'fixer',
  'critic',
  'storyteller',
  'writer',
  'finisher',
];

/** Whether a card has code state: a branch, or a work run naming it. Marking it research would close it with no critic or deploy. */
const hasCodeState = (home: string, item: Item): boolean =>
  !!item.branch || namedByRuns(item, readAgents(home).agents);

/** The card, when a run can be launched for it: one that is there and neither dropped, landed, nor (for an author) on hold. */
function launchableCard(home: string, store: BacklogStore, input: DispatchInput): Item {
  const item = store.items().find((one) => one.id === input.card);
  if (!item) {
    throw new Error(`no backlog item ${input.card}`);
  }
  if (isDropped(item)) {
    throw new Error(`${item.id} was dropped`);
  }
  if (isLanded(item)) {
    throw new Error(`${item.id} already landed (done)`);
  }
  if (item.research && CODE_ROLES.includes(input.role)) {
    throw new Error(
      `${item.id} is a research card (no code): dispatch --role research, or once-upon backlog research ${item.id} --off first`,
    );
  }
  if (input.role === 'research' && !item.research && hasCodeState(home, item)) {
    throw new Error(
      `${item.id} has code (a branch or a work run): a research mark would close it at the hand-back. Use --role helper for a lookup on it`,
    );
  }
  if (input.role === 'author' && isOnHold(item)) {
    throw new Error(
      `${item.id} is on hold (paused): release it with once-upon backlog hold ${item.id} --off to launch an author`,
    );
  }
  return item;
}

/** The branch the work is on: the card's, or the one typed for a card with none. */
function branchOf(item: Item, input: DispatchInput): string {
  // a research run has no branch: the card's id names its run and notes
  if (input.role === 'research') {
    return item.branch ?? text(input.branch) ?? item.id;
  }
  const branch = item.branch ?? text(input.branch);
  if (!branch) {
    throw new Error(`${item.id} has no branch: pass --branch NAME (the branch the work is on)`);
  }
  return branch;
}

/** The author's plan has no success check; an author that builds and a fixer have one. */
function refuseNoCheck(input: DispatchInput): void {
  const { role } = input;
  const needsCheck = role === 'author' ? !input.plan : role === 'fixer';
  if (needsCheck && !text(input.check)) {
    throw new Error(
      `a${role === 'author' ? 'n' : ''} ${role} needs --check TEXT, its success check`,
    );
  }
}

/** A chapter writer and a finisher read a story folder, which they are told by flags. */
function refuseNoStory(input: DispatchInput): void {
  if (input.role === 'writer' && (!text(input.key) || !text(input.dir))) {
    throw new Error('a chapter writer needs --key KEY and --dir DIR (the story folder)');
  }
  if (input.role === 'finisher' && (!text(input.story) || !text(input.dir))) {
    throw new Error('a finisher needs --story ID and --dir DIR (the story folder)');
  }
}

/** An author's plan and build are shapes of the author role; every other role is its own shape. */
function shapeOf(input: DispatchInput): Shape {
  if (input.role !== 'author') {
    return input.role;
  }
  if (input.plan) {
    return 'plan';
  }
  return input.fromNotes ? 'build' : 'author';
}

const HASH_LEN = 5;

/** `name` as is when it fits RUN_NAME_MAX; else cut, ending in a short hash of the whole name so two long names never meet (a kept `tail` stays last when it fits). */
export function fitRunName(name: string, tail = ''): string {
  if (name.length <= RUN_NAME_MAX) {
    return name;
  }
  const hash = createHash('sha1').update(name).digest('hex').slice(0, HASH_LEN);
  const keepTail = name.endsWith(tail) && tail.length + HASH_LEN + 2 <= RUN_NAME_MAX ? tail : '';
  const body = name.slice(0, name.length - keepTail.length);
  const room = RUN_NAME_MAX - keepTail.length - HASH_LEN - 1;
  return `${body.slice(0, room).replace(/-+$/, '')}-${hash}${keepTail}`;
}

/** A run name from its prefix, branch and suffix, fitted to RUN_NAME_MAX. */
export function runNameOf(prefix: string, branch: string, suffix = ''): string {
  return fitRunName(`${prefix}${flat(branch)}${suffix}`, suffix);
}

/** The run's name: the branch's, with the prefix and suffix its shape gives it; a given --name is fitted too. */
function nameOf(input: DispatchInput, shape: Shape, branch: string): string {
  const given = text(input.name);
  if (given) {
    return fitRunName(given);
  }
  const parts: Record<Shape, { prefix: string; suffix: string }> = {
    author: { prefix: '', suffix: '' },
    plan: { prefix: '', suffix: '' },
    build: { prefix: '', suffix: '-build' },
    fixer: { prefix: 'fix-', suffix: '' },
    critic: { prefix: 'review-', suffix: '' },
    storyteller: { prefix: 'story-', suffix: '' },
    helper: { prefix: 'check-', suffix: '' },
    research: { prefix: 'research-', suffix: '' },
    writer: { prefix: 'fw-', suffix: `-${text(input.key) ?? 'x'}` },
    finisher: { prefix: 'finish-', suffix: '' },
  };
  return runNameOf(parts[shape].prefix, branch, parts[shape].suffix);
}

/** The brief's facts that a launch settles: the card's, the paths, and the names. */
interface Launching {
  item: Item;
  shape: Shape;
  name: string;
  sid: string;
  branch: string;
  main: string;
  worktree: string;
  notes: string;
  /** the user's own lines for a general-purpose brief (`<home>/editor/brief-extra.md`) */
  extra: string | null;
  /** launched as general-purpose, so the brief carries the lean type's standing rules */
  general: boolean;
  /** the base the brief's diff and story run from */
  base: string;
}

/** The standing line a kept-approval fix adds to a brief: the conflict fixer must rebase, and the critic of a conflict fix or a rebase checks what it kept. */
function keptApprovalLine(
  home: string,
  input: DispatchInput,
  item: Item,
  shape: Shape,
): string | undefined {
  if (shape === 'fixer' && input.conflictFix) {
    return 'This is a conflict fix: resolve the conflict by rebasing onto the other branch, never by merging it (a merge loses the approval it keeps).';
  }
  const latest = runsOf(item, readAgents(home).agents)
    .filter((run) => run.role === 'fixer')
    .at(-1);
  if (shape !== 'critic') {
    return undefined;
  }
  if (latest?.rebase) {
    return 'The latest fix was a rebase that kept the approval: check that each replayed commit has the same patch as the approved one (git range-diff); any difference is a finding.';
  }
  if (!latest?.conflictFix) {
    return undefined;
  }
  const approved = input.approvedSha;
  const task = latest.task ? ` Its task: ${latest.task.slice(0, 200)}` : '';
  return `The latest fix resolved a conflict with another approved branch and kept the approval${approved ? ` of ${shortSha(approved)}` : ''}: check the delta from the approved commit stays within resolving that conflict, and say whether the conflict is gone; anything else is a finding.${task}`;
}

/** The brief the editor hands to the Agent call. */
function briefOf(home: string, input: DispatchInput, launching: Launching, now: Date): string {
  const { item, shape, branch } = launching;
  const reviewFile = path.join(
    home,
    'reviews',
    `${localDate(now)}-${flat(branch)}-agent-review.md`,
  );
  return renderBrief({
    shape,
    name: launching.name,
    sid: launching.sid,
    card: item.id,
    title: item.title,
    note: item.note,
    checkout: launching.main,
    worktree: launching.worktree,
    notes: launching.notes,
    branch,
    base: launching.base,
    check: optional(input.check),
    task:
      [optional(input.task), keptApprovalLine(home, input, item, shape)]
        .filter(Boolean)
        .join('\n') || undefined,
    out: text(input.out) ?? (shape === 'research' ? undefined : reviewFile),
    findingsFrom: optional(input.findingsFrom),
    fromNotes: optional(input.fromNotes),
    fanOut: !!input.fanOut,
    prDraft: shipsByPr(repoSettings(readSettings(home), item.repo)),
    deployGate: !!repoSettings(readSettings(home), item.repo).deploy_gate,
    look: !!input.look || namesUiWork(item.title, input.task, item.note),
    dir: optional(input.dir),
    key: optional(input.key),
    story: optional(input.story),
    failed: optional(input.failed),
    // a general-purpose agent gets none of agents/*.md, so its prompt carries them
    rules: launching.general ? agentRules(LAUNCH[shape].type) : null,
    extra: launching.extra,
  });
}

/** The round a critic or storyteller starts from when the card's branch has new commits on top of a push (null for every other role, which read no base of this kind). */
function roundOf(
  home: string,
  item: Item,
  branch: string,
  role: DispatchRole,
  main: string,
): RoundBase | null {
  if (role !== 'critic' && role !== 'storyteller') {
    return null;
  }
  return roundBaseOf({ branch, pr: item.pr }, runsOf(item, readAgents(home).agents), main);
}

/** The run's start: a run of the card, on its branch, with the model and effort its shape launches with. */
function startOf(input: DispatchInput, launching: Launching): RunStart {
  const { item, branch } = launching;
  const launch = LAUNCH[launching.shape];
  return {
    name: launching.name,
    sid: launching.sid,
    session: input.session,
    role: runRole(input.role),
    task: (text(input.task) ?? `${input.role} of ${item.title}`).split('\n')[0].slice(0, 200),
    model: launch.model,
    effort: launch.effort,
    cwd: launching.main,
    card: item.id,
    branch: item.branch || input.role === 'research' ? null : branch,
    notes: launching.notes,
    by: text(input.by),
    ...(input.deployFix && input.role === 'fixer' ? { deployFix: true } : {}),
    ...(input.conflictFix && input.role === 'fixer' ? { conflictFix: true } : {}),
    ...(input.rebase && input.role === 'fixer' ? { rebase: true } : {}),
  };
}

/** True when `dir` is a checkout whose origin, on any host (GitHub, Azure DevOps, https or ssh), names `repo`. */
function isCheckoutOf(dir: string, repo: string): boolean {
  try {
    checkoutRoot(dir);
    return remoteNamed(remoteUrl(dir), repo);
  } catch {
    return false;
  }
}

/**
 * The folder the card's checkout is found from: `cwd` only when its origin names the card's repo (a checkout with another
 * origin, or none, is not the card's), else the checkout checkouts.json (or checkout_dirs) knows for the card's repo, else
 * a refusal. A card with no repo keeps `cwd`.
 */
function checkoutDir(home: string, item: Item, cwd: string): string {
  if (!item.repo || isCheckoutOf(cwd, item.repo)) {
    return cwd;
  }
  const known = checkoutFor(home, item.repo);
  if (!known) {
    throw new Error(
      `no checkout known for ${item.repo}: run once-upon from a checkout of it, or open it once so checkouts.json has it`,
    );
  }
  return known;
}

/**
 * The roles that run in the card's worktree and are not the author, which makes its own (a plan or build's brief says how): the
 * fixer and storyteller write there and the critic reads it. A helper is left out: its brief names no worktree.
 */
const RUNS_IN_CARD_WORKTREE: ReadonlySet<DispatchRole> = new Set([
  'fixer',
  'storyteller',
  'critic',
]);

/** The branch and repo the card's work is recorded on (its attach, else what its start recorded). */
const recordedBranch = (item: Item): string | null =>
  attachedTo(item)?.branch ?? item.branch ?? null;

/** What the card's record disagrees with `branch` and `item.repo` about, or null: one fact for the path, the brief and the checkout. */
function recordSplit(item: Item, branch: string): string | null {
  const recorded = recordedBranch(item);
  if (!recorded) {
    return `${item.id} has no recorded branch, so its worktree cannot be recreated: attach the card to its branch first`;
  }
  if (recorded !== branch) {
    return `${item.id}'s recorded branch ${recorded} is not ${branch}, the branch this dispatch names for its path and brief: fix the card's branch (once-upon backlog branch ${item.id} NAME) first`;
  }
  const attachedRepo = attachedTo(item)?.repo;
  if (attachedRepo && attachedRepo !== item.repo) {
    return `${item.id} is attached to ${attachedRepo} but is a card of ${item.repo}, whose checkout is the one used: fix the card's repo first`;
  }
  return null;
}

/** Where git has the branch checked out, from `git worktree list` (null when nowhere or unreadable). */
function checkedOutAt(main: string, branch: string): string | null {
  try {
    return (
      parseWorktreeEntries(worktreeList(main)).find((entry) => entry.branch === branch)?.path ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * A fixer, critic or storyteller (the readers get the same, so the brief's path always exists) whose worktree folder is gone gets
 * it back: `git worktree add <path> <branch>` from the repo's known checkout, on the same `branch` the path and brief name. Every
 * input is a recorded fact: no recorded branch, a record that differs from `branch`, or no local branch of that name refuses
 * before anything is made (no fetch, no new branch from a guessed base). A folder that is there is left alone for the worktree
 * check to judge; a folder git still registers but that is gone is forgotten first.
 */
function recreateMissingWorktree(facts: {
  item: Item;
  main: string;
  worktree: string;
  branch: string;
}): void {
  const { item, main, worktree, branch } = facts;
  if (existsSync(worktree)) {
    return;
  }
  const split = recordSplit(item, branch);
  if (split) {
    throw new Error(split);
  }
  if (!hasLocalBranch(main, branch)) {
    throw new Error(
      `the worktree ${worktree} is gone and ${item.id}'s recorded branch ${branch} is not a local branch of ${main}: restore the branch (nothing is fetched or guessed)`,
    );
  }
  forgetMissingWorktree(main, worktree);
  try {
    worktreeAdd(main, worktree, branch);
  } catch (err) {
    const elsewhere = checkedOutAt(main, branch);
    const where = elsewhere ? ` (git has ${branch} checked out at ${elsewhere})` : '';
    throw new Error(
      `could not recreate the worktree ${worktree} on ${branch}${where}: ${(err as Error).message}`,
    );
  }
}

export async function dispatchRun(
  home: string,
  input: DispatchInput,
  options: RunIo & { now?: Date } = {},
): Promise<Dispatched> {
  const { role } = input;
  const now = options.now ?? new Date();
  refuseBadShape(input);
  const store = new BacklogStore(home);
  const item = launchableCard(home, store, input);
  const branch = branchOf(item, input);
  refuseNoCheck(input);
  const shape = shapeOf(input);
  const name = nameOf(input, shape, branch);
  refuseNoStory(input);
  const sid = text(input.sid) ?? input.session?.slice(0, 8) ?? '';
  const main = mainCheckout(checkoutDir(home, item, input.cwd));
  const paths = workPaths(main, branch);
  const { notes } = paths;
  // the card's recorded worktree when it has one, else the convention
  const worktree = item.worktree || paths.worktree;
  if (RUNS_IN_CARD_WORKTREE.has(role)) {
    recreateMissingWorktree({ item, main, worktree, branch });
  }
  if (role === 'fixer') {
    const problem = worktreeProblem(worktree, { repo: item.repo, branch });
    if (problem) {
      throw new Error(`${problem}: fix the worktree before a fixer starts`);
    }
  }
  // only --general (or a missing lean type) launches general-purpose: a brief-extra.md never switches the type
  const general = !!input.general;
  const extra = general
    ? text(readLogText(path.join(home, 'editor', 'brief-extra.md')).trim())
    : null;
  const round = text(input.base) ? null : roundOf(home, item, branch, role, main);
  const launching: Launching = {
    item,
    base: text(input.base) ?? round?.sha ?? defaultBranch(main),
    shape,
    name,
    sid,
    branch,
    main,
    worktree,
    notes,
    extra,
    general,
  };
  const prompt = briefOf(home, input, launching, now);
  const launch = LAUNCH[shape];
  const started = await startRun(home, startOf(input, launching), options);
  // a fixer's worktree is where the card's work is (ADR-29); the start was accepted, so nothing is written for a refusal
  if (role === 'fixer') {
    store.link(item.id, { worktree, by: text(input.by) ?? name });
  }
  // the research mark is what lets the run's done hand-back land the card (a lookup run on a code card never does)
  if (role === 'research' && !item.research) {
    store.research(item.id, true, text(input.by) ?? name);
  }
  return {
    name,
    role,
    subagentType: general ? 'general-purpose' : launch.type,
    model: launch.model,
    effort: launch.effort,
    description: `${name}: ${role} for ${item.id}`,
    prompt,
    run: started.run,
    round,
  };
}

/** The first line of a dispatch's output: the Agent call's arguments. */
export const callLine = (done: Dispatched): string =>
  agentCall({
    subagentType: done.subagentType,
    name: done.name,
    model: done.model,
    effort: done.effort,
    description: done.description,
  });
