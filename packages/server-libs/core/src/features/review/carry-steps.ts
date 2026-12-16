import { commitLog, commitOf, isAncestor } from '@once-upon-a-diff/adapters/git';
import { isApprovalPushed, isCarriableByFixer } from '@once-upon-a-diff/stories/story-carried';
import type { Approval } from '@once-upon-a-diff/stories/story-state';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { rebasedOnto } from './carry-rebase.ts';
import { approvedStoryOf, isFinishedFixer } from './carry-story.ts';
import type { LocalEntry } from './story-lists.ts';

/** Whether the run amends the approved commits and keeps the approval: a failed deploy's fix, or a fix that resolves a conflict with another approved branch. */
export const amendsApproved = (run: Pick<LedgerAgent, 'deployFix' | 'conflictFix'>): boolean =>
  run.deployFix === true || run.conflictFix === true;

/** Whether the run began with the branch at the approved commit or past it (an unknown start counts): a rebase the run made itself starts there. */
export const startedOnApproved = (repo: string, run: LedgerAgent, approved: string): boolean =>
  !run.tip || isAncestor(repo, approved, run.tip);

export type CarryStep = { base: string | null } | { why: string };

/**
 * Whether an amending run began at the approved commit, or at a rebase of it with the same patches: earlier work nobody
 * approved is not the run's to carry. An unknown start (or an approval with no base) is let through.
 */
export function startedFromApproved(
  repo: string,
  run: LedgerAgent,
  approval: Approval,
  told: string | undefined,
): boolean {
  if (!run.tip || run.tip === approval.head_oid || !approval.base_oid) {
    return true;
  }
  const approved = commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`]);
  return !!rebasedOnto({ repo, tip: run.tip, approved, told, since: 0, patchesOnly: true });
}

export interface CarryTarget {
  stories: StoryStore;
  branch: string;
  entry: LocalEntry;
  approval: Approval;
  repo: string;
  tip: string;
}

function carriedTip(repo: string, ref: string, commit: string, approval: Approval): string | null {
  const tip = commitOf(repo, ref);
  return tip && tip === commitOf(repo, commit) && tip !== approval.head_oid ? tip : null;
}

export function carryTarget(home: string, run: LedgerAgent, now: number): CarryTarget | null {
  const commit = run.result?.commit;
  if (!isFinishedFixer(run) || !commit) {
    return null;
  }
  const found = approvedStoryOf(home, run, now);
  if (!found) {
    return null;
  }
  const { stories, branch, entry, approval } = found;
  if (!entry.repo_path || !entry.head_ref || !isCarriableByFixer(approval, now)) {
    return null;
  }
  const repo = entry.repo_path;
  const tip = carriedTip(repo, entry.head_ref, commit, approval);
  if (!tip) {
    return null;
  }
  return { stories, branch, entry, approval, repo, tip };
}

export type CarryBasis = CarryTarget & {
  run: LedgerAgent;
  told: string | undefined;
  since: number;
};

export function carryAmended({ repo, run, approval, branch, tip, since }: CarryBasis): CarryStep {
  if (!amendsApproved(run)) {
    return { why: 'the tip adds commits on the approved ones: that is new work, not a rebase' };
  }
  if (isApprovalPushed(repo, branch, approval.head_oid)) {
    return { why: 'the approved commit is already pushed, so a commit after it is a later round' };
  }
  const made = commitLog(repo, [`${approval.head_oid}..${tip}`]);
  if (!made.length || made.some((one) => !(Date.parse(one.at) >= since))) {
    return {
      why: 'commits older than the run lie between the approved commit and the tip (a merge brings in the other branch’s history): rebase onto the other branch, do not merge it',
    };
  }
  return { base: null };
}

export function carryRebased({ repo, run, approval, tip, told, since }: CarryBasis): CarryStep {
  const approved = approval.base_oid
    ? commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`])
    : [];
  const base = rebasedOnto({
    repo,
    tip,
    approved,
    told,
    since,
    // a deploy fix or conflict fix keeps the approval through an amend that changed the code, and a `--rebase` through a resolved conflict: the subjects are enough for those
    unmovedBase: amendsApproved(run) ? null : approval.base_oid,
    // a run with no keep flag, or one whose base moved before it started (a hand rebase that lapsed the approval), carries the same patches only
    patchesOnly: !(
      amendsApproved(run) ||
      (run.rebase && startedOnApproved(repo, run, approval.head_oid))
    ),
  });
  return base
    ? { base }
    : { why: 'the tip is not the approved commits rebased (same count, same patches or subjects)' };
}
