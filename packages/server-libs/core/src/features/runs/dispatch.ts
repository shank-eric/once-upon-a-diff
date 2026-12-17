/*
 * Launches an agent for a card in one call: the preflight, the run's start and the brief the editor hands to its Agent call
 * (`once-upon dispatch`). The run is what takes the card (ADR-29): the registry keeps its own refusals (one open author per
 * card, a critic needs a branch...) and they are not copied here, so a refused start writes nothing. No CLI types, and nothing
 * written but the backlog and agents events: the author makes its own worktree.
 */
import { readLogText } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { worktreeProblem } from '@once-upon-a-diff/state/queues/backlog/worktree-check';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { roundBaseOf, type RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';
import path from 'node:path';
import { LAUNCH, agentCall, type Shape } from './briefs.ts';
import { defaultBranch, mainCheckout, workPaths } from './checkout.ts';
import { startRun, type RunIo } from './start-run.ts';
import { briefOf, type Launching } from './dispatch-brief.ts';
import {
  text,
  type DispatchInput,
  type DispatchRole,
  type Dispatched,
  type Item,
} from './dispatch-input.ts';
import { nameOf, shapeOf } from './dispatch-names.ts';
import {
  branchOf,
  launchableCard,
  refuseBadShape,
  refuseNoCheck,
  refuseNoStory,
} from './dispatch-refusals.ts';
import {
  RUNS_IN_CARD_WORKTREE,
  checkedOutAt,
  checkoutDir,
  recreateMissingWorktree,
} from './dispatch-worktree.ts';

export { DISPATCH_ROLES } from './dispatch-input.ts';
export type { DispatchInput, DispatchRole, Dispatched } from './dispatch-input.ts';
export { fitRunName, runNameOf } from './dispatch-names.ts';

type RunStart = Parameters<typeof startRun>[1];

/** The run's role on the board: a writer and a finisher are storytellers. */
const runRole = (role: DispatchRole): string =>
  role === 'writer' || role === 'finisher' ? 'storyteller' : role;

/** The round a critic or storyteller starts from when the card's branch has new commits on top of a push (null for every other role, which read no base of this kind). */
function roundOf(facts: {
  home: string;
  item: Item;
  branch: string;
  role: DispatchRole;
  main: string;
}): RoundBase | null {
  const { home, item, branch, role, main } = facts;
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

function prepareWork(home: string, input: DispatchInput, item: Item, branch: string) {
  const main = mainCheckout(checkoutDir(home, item, input.cwd));
  const paths = workPaths(main, branch);
  // the card's recorded worktree, else where git has the branch (a main checkout included), else the convention
  const worktree = item.worktree || checkedOutAt(main, branch) || paths.worktree;
  if (RUNS_IN_CARD_WORKTREE.has(input.role)) {
    recreateMissingWorktree({ item, main, worktree, branch });
  }
  if (input.role === 'fixer') {
    const problem = worktreeProblem(worktree, { repo: item.repo, branch });
    if (problem) {
      throw new Error(`${problem}: fix the worktree before a fixer starts`);
    }
  }
  return { main, worktree, notes: paths.notes };
}

/** The user's own lines for a general-purpose brief; only --general (or a missing lean type) launches general-purpose, a brief-extra.md never switches the type. */
const briefExtra = (home: string, general: boolean): string | null =>
  general ? text(readLogText(path.join(home, 'editor', 'brief-extra.md')).trim()) : null;

function launchingOf(
  home: string,
  input: DispatchInput,
  facts: { item: Item; shape: Shape; name: string; branch: string },
): Launching {
  const { item, branch } = facts;
  const { main, worktree, notes } = prepareWork(home, input, item, branch);
  const general = !!input.general;
  const round = text(input.base) ? null : roundOf({ home, item, branch, role: input.role, main });
  return {
    ...facts,
    base: text(input.base) ?? round?.sha ?? defaultBranch(main),
    sid: text(input.sid) ?? input.session?.slice(0, 8) ?? '',
    main,
    worktree,
    notes,
    extra: briefExtra(home, general),
    general,
    round,
  };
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
  const launching = launchingOf(home, input, { item, shape, name, branch });
  const prompt = briefOf(home, input, launching, now);
  const launch = LAUNCH[shape];
  const started = await startRun(home, startOf(input, launching), options);
  linkOrMarkAfterStart(store, input, launching);
  return {
    name,
    role,
    subagentType: launching.general ? 'general-purpose' : launch.type,
    model: launch.model,
    effort: launch.effort,
    description: `${name}: ${role} for ${item.id}`,
    prompt,
    run: started.run,
    round: launching.round,
  };
}

function linkOrMarkAfterStart(
  store: BacklogStore,
  input: DispatchInput,
  launching: Launching,
): void {
  const { item, name, worktree, main } = launching;
  // a fixer's worktree is where the card's work is (ADR-29), unless that is the main checkout
  if (input.role === 'fixer' && worktree !== main) {
    store.link(item.id, { worktree, by: text(input.by) ?? name });
  }
  // the research mark is what lets the run's done hand-back land the card (a lookup run on a code card never does)
  if (input.role === 'research' && !item.research) {
    store.research(item.id, true, text(input.by) ?? name);
  }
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
