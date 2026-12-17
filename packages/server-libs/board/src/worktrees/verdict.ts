/** judge: the one place that decides whether a worktree may be cleaned up. */
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { canonicalRepo } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import type { BoardWorktree } from '@once-upon-a-diff/contracts/types';
import { repoName } from '@once-upon-a-diff/terms/text';
import type { WorktreeFacts } from './worktree-facts.ts';

/** a worktree made this lately is never offered for cleanup */
const NEW_MS = 60 * 60 * 1000;

/** What the board knows around a worktree that git does not. */
export interface JudgeContext {
  /** live sessions and open registered agents whose folder is in it */
  inUse: BoardWorktree['in_use'];
  pr: BoardWorktree['pr'];
  /** repos whose branches are never deleted (names, lowercase) */
  keepBranches: string[];
  /** now (ms) */
  now: number;
}

/** Whether a repo's branches are on the never-delete list: by owner/name, name, or the main checkout's folder. */
function branchesKept(facts: Pick<WorktreeFacts, 'repo' | 'main'>, keep: string[]): boolean {
  const names = [facts.repo, repoName(facts.repo), path.basename(facts.main)].map((name) =>
    (name ?? '').toLowerCase(),
  );
  return keep.some((name) => !!name && names.includes(name.toLowerCase()));
}

const stateOf = (unknown: boolean, dirty: boolean): BoardWorktree['state'] => {
  if (unknown) {
    return 'unknown';
  }
  return dirty ? 'dirty' : 'clean';
};

/**
 * The board's view of a worktree, and whether Clean up may be offered: clean (status known), nothing working in it, not
 * locked, not new, and its work is in live or main, or superseded there, or its PR merged with nothing unpushed.
 * Unpushed commits only matter when it is none of merged or superseded. Pure.
 */
/** What a worktree is, first rule that fits. */
function verdictOf(facts: WorktreeFacts, context: JudgeContext): BoardWorktree['verdict'] {
  // a branch that never moved is new work, unless origin has it too (a review checkout: nothing is local)
  const isNew =
    (!!facts.branch && facts.unmoved && !facts.onRemote) ||
    (facts.created !== null && context.now - facts.created < NEW_MS);
  const rules: [boolean, BoardWorktree['verdict']][] = [
    [isNew, 'new'],
    [!!facts.merged, 'merged'],
    [!!facts.superseded, 'superseded'],
    [isShipped({ pr: context.pr }), 'pr_merged'],
    [!!facts.branch && facts.unmoved && facts.onRemote, 'pushed'],
    [facts.merged === null, 'unknown'],
  ];
  return rules.find(([fits]) => fits)?.[1] ?? 'unmerged';
}

/** What a worktree says about its own state, which the keep reasons read. */
interface TreeState {
  dirty: boolean;
  unknownStatus: boolean;
  onDefault: boolean;
}

const isInMainLine = (verdict: BoardWorktree['verdict']): boolean =>
  verdict === 'merged' || verdict === 'superseded' || verdict === 'pushed';

const attentionReasons = (facts: WorktreeFacts): (string | false)[] => [
  !!facts.attention && `needs attention: ${facts.attention}`,
  facts.detached &&
    facts.reachable !== true &&
    'its HEAD is on no branch, so removing it would lose the commits',
];

const treeReasons = (
  facts: WorktreeFacts,
  { dirty, unknownStatus, onDefault }: TreeState,
): (string | false)[] => [
  onDefault && 'on the default branch',
  unknownStatus && 'clean or dirty not known',
  !unknownStatus && dirty && `dirty (${facts.modified} modified, ${facts.untracked} untracked)`,
];

/** Why the worktree is not removed (none when it is): what is unsafe about it, in the order they are told. */
function keepReasons(
  facts: WorktreeFacts,
  context: JudgeContext,
  verdict: BoardWorktree['verdict'],
  { dirty, unknownStatus, onDefault }: TreeState,
): string[] {
  const inMain = isInMainLine(verdict);
  const reasons: (string | false | null)[] = [
    ...attentionReasons(facts),
    !!facts.loaded && 'scanning',
    context.inUse.length > 0 && `in use by ${context.inUse.map((one) => one.label).join(', ')}`,
    facts.locked && 'locked',
    ...treeReasons(facts, { dirty, unknownStatus, onDefault }),
    verdictReason(facts, verdict),
    !inMain && unpushedReason(facts.unpushed),
    context.pr.state === 'open' && !inMain && `PR #${context.pr.number} open`,
  ];
  return reasons.filter((reason): reason is string => !!reason);
}

/** The keep reason a verdict gives: new, unmerged or unknown work. */
function verdictReason(facts: WorktreeFacts, verdict: BoardWorktree['verdict']): string | null {
  if (verdict === 'new') {
    return facts.branch && facts.unmoved
      ? 'no commits of its own yet'
      : 'made less than an hour ago';
  }
  if (verdict === 'unmerged') {
    return 'not in the main line';
  }
  return verdict === 'unknown' ? 'merge state not known' : null;
}

function unpushedReason(unpushed: number | null): string | null {
  if (unpushed === null) {
    return 'unpushed commits not known';
  }
  return unpushed > 0 ? `${unpushed} unpushed` : null;
}

const isOnDefaultBranch = (facts: WorktreeFacts): boolean =>
  !!facts.branch &&
  (NON_WORK_BRANCHES.has(facts.branch) ||
    facts.branch === facts.mainBranch ||
    facts.branch === facts.defaultBranch);

/** Whether removing the worktree also deletes its branch: only a merged one that is not a default or a kept branch. */
const deletesBranch = (
  facts: WorktreeFacts,
  context: JudgeContext,
  verdict: BoardWorktree['verdict'],
  onDefault: boolean,
): boolean =>
  verdict === 'merged' &&
  !!facts.branch &&
  !onDefault &&
  !branchesKept(facts, context.keepBranches);

export function judge(facts: WorktreeFacts, context: JudgeContext): BoardWorktree {
  const verdict = verdictOf(facts, context);
  const stale = !!facts.loaded;
  const dirty = (facts.modified ?? 0) + (facts.untracked ?? 0) > 0;
  const unknownStatus = facts.modified === null || facts.untracked === null;
  const onDefault = isOnDefaultBranch(facts);
  const keep = keepReasons(facts, context, verdict, { dirty, unknownStatus, onDefault });
  const removable = keep.length === 0;
  return {
    path: facts.path,
    name: path.basename(facts.path),
    repo: facts.repo,
    lane: canonicalRepo(facts.repo) ?? path.basename(facts.main),
    main: facts.main,
    branch: facts.branch,
    last_commit_at: facts.lastCommitMs ? new Date(facts.lastCommitMs).toISOString() : null,
    state: stateOf(unknownStatus, dirty),
    modified: facts.modified,
    untracked: facts.untracked,
    unpushed: facts.unpushed,
    size_kb: facts.sizeKb,
    pr: context.pr,
    verdict,
    in_use: context.inUse,
    locked: facts.locked,
    ignored: facts.ignored ?? [],
    stories: facts.stories ?? [],
    attention: facts.attention ?? null,
    stale,
    removable,
    keep,
    deletes_branch: removable && deletesBranch(facts, context, verdict, onDefault),
  };
}
