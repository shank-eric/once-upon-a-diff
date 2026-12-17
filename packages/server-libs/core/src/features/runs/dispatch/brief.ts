import { readLogText } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { readSettings, repoSettings, shipsByPr } from '@once-upon-a-diff/foundation/settings';
import { shortSha } from '@once-upon-a-diff/terms/text';
import path from 'node:path';
import { LAUNCH, namesUiWork, renderBrief, type Shape } from '../briefs.ts';
import { flat } from '../checkout.ts';
import { optional, text, type DispatchInput, type Item } from './input.ts';

/** The standing rules of a lean agent type: its definition's body, in this checkout's agents/ folder (the once-upon repo's). */
const AGENTS_DIR = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  'agents',
);
function agentRules(type: string): string | null {
  const file = readLogText(path.join(AGENTS_DIR, `${type}.md`));
  const body = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(file)?.[1] ?? '';
  return body.trim() || null;
}

const localDate = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** The brief's facts that a launch settles: the card's, the paths, and the names. */
export interface Launching {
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
  round: RoundBase | null;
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
export function briefOf(
  home: string,
  input: DispatchInput,
  launching: Launching,
  now: Date,
): string {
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
