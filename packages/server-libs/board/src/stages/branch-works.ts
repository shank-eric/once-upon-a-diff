import { branchKey, prWorkKey } from '@once-upon-a-diff/terms/ids';
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import type { BranchPr } from '@once-upon-a-diff/core/features/review/github-checks';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import type { PrWatcher } from './pr-watcher.ts';
import type { Work } from './types.ts';
import { isBranchWithLocalStory, isResolved, type BranchWithLocalStory } from './work-basics.ts';

/** The PR GitHub's cache already holds for a branch's work (its `branchPr` answer, then that PR's info), or null. */
function knownBranchPr(review: PrWatcher, work: BranchWithLocalStory): PrInfo | null {
  const found = review.branchPr(work.repo, work.branch);
  return found ? review.info(work.repo, found.number) : null;
}

/**
 * A branch's card with an unresolved local story (approved, or not yet reviewed) and no PR yet takes the PR GitHub says
 * the branch has, whether or not a session is on the branch (sessions.ts does the same for a session's). Without this a
 * squash-merged branch has no PR on its card and an approved story would sit in Ready to ship. An open PR is taken as it
 * is. A merged one only when its last commit is the story's head or its approved head, or one of those is among its
 * commits (GitHub may have added one after the approval), so a branch that went on after an older PR merged keeps its card. A PR that already has a work of its own (one of yours from GitHub's list, before GitHub has
 * said which branch it is from) is not doubled: an open one takes the local story (whatever mark that work carries), and the branch's card goes. A resolved
 * story is not asked about. A story whose card is closed takes none: the branch's PR is a later card's.
 */
export function linkBranchWorks(
  works: Map<string, Work>,
  review: PrWatcher,
  { checkouts, headsOf, nowMs, closedCards }: BranchLinkFacts,
): void {
  for (const work of [...works.values()]) {
    if (
      !isBranchWithLocalStory(work) ||
      closedCards.has(work.card ?? '') ||
      isResolved(work.local, knownBranchPr(review, work))
    ) {
      continue;
    }
    const checkout = checkouts.get(branchKey(work.repo, work.branch));
    if (!checkout) {
      continue;
    }
    const heads = headsOf.get(work.local.id) ?? [];
    review.kickBranch(work.repo, work.branch, checkout.checkout, nowMs, heads);
    const found = review.branchPr(work.repo, work.branch);
    if (found) {
      linkBranchWork(works, work, found, heads);
    }
  }
}

interface BranchLinkFacts {
  checkouts: Map<string, { story: string; checkout: string }>;
  headsOf: Map<string, string[]>;
  nowMs: number;
  closedCards: Set<string>;
}

/** The PR already has a work of its own: the branch's card goes, and its local story goes on the PR's work unless that has a story. */
function moveToPrWork(works: Map<string, Work>, work: BranchWithLocalStory, there: Work): void {
  if (!there.story && !there.local) {
    there.local = work.local;
  }
  there.branch = there.branch ?? work.branch;
  works.delete(work.key);
}

/** The story's own commit is the PR's last, or among its commits when GitHub added one after the approval. */
const isStoryCommitOf = (found: BranchPr, heads: string[]): boolean =>
  (!!found.head_oid && heads.includes(found.head_oid)) ||
  !!found.shipped?.some((head) => heads.includes(head));

/** Gives a branch's work the PR GitHub says the branch has (see linkBranchWorks). */
function linkBranchWork(
  works: Map<string, Work>,
  work: BranchWithLocalStory,
  found: BranchPr,
  heads: string[],
): void {
  const there = works.get(prWorkKey(work.repo, found.number));
  if (there) {
    if (found.state === 'open') {
      moveToPrWork(works, work, there);
    }
    return;
  }
  if (isShipped({ pr: found })) {
    if (!isStoryCommitOf(found, heads)) {
      return;
    }
    work.mergedAt = found.merged_at;
  }
  work.number = found.number;
}
