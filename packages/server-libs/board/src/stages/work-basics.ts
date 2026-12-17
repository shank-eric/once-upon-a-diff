import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import type { InboxLocalStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import { localWaitsOnReview } from '../columns/index.ts';
import type { PrWatcher } from './pr-watcher.ts';
import type { Work } from './types.ts';

export type Start = (work: Omit<Work, 'sessions' | 'local'>) => void;

/** Adds a work to the map, with no session and no local story yet. */
export function startWork(works: Map<string, Work>, work: Omit<Work, 'sessions' | 'local'>): void {
  works.set(work.key, { ...work, local: null, sessions: [] });
}

/** The branch a work is on: its own, else the one GitHub says its PR is from, else the one its stored card recorded. */
export const branchOfWork = (review: PrWatcher, work: Work): string | null | undefined =>
  work.branch ??
  (work.repo && work.number ? review.info(work.repo, work.number)?.branch : null) ??
  work.recordedBranch;

/** The card a work's PR story recorded (a merged work's story too). */
export const recordedOf = (work: Work): string | undefined => work.story?.card ?? work.mergedCard;

/** A work that is only a branch's local story: no PR, no PR story, not merged, on a repo and branch. */
export type BranchWithLocalStory = Work & { local: InboxLocalStory; repo: string; branch: string };

export function isBranchWithLocalStory(work: Work): work is BranchWithLocalStory {
  return !!work.local && !work.number && !work.story && !work.mergedAt && hasRepoAndBranch(work);
}

/**
 * A local story that neither waits on review (`localWaitsOnReview`: a check marked it done, a hand mark counts for nothing)
 * nor is approved: resolved, so GitHub is not asked about its branch. `pr` is the PR already known for the branch, if any.
 */
export function isResolved(local: InboxLocalStory, pr: PrInfo | null = null): boolean {
  return !local.approved_at && !localWaitsOnReview(local, pr);
}
