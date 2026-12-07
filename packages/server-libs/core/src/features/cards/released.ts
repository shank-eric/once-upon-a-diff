/**
 * Which open backlog cards are released for review (`backlog after`, ADR-25): the one function the board and `card status` both call, so
 * they agree. A card is released when any sign says its work is approved (Eric 12/7): a local story approved at its head, Ready to ship,
 * or an approving PR review. Each reader supplies the signs it can see (the board sees all three; `card status` reads files only, so
 * it has no PR review). A card's own sign counts only while it is not itself held for an unreleased base (`releasedBases`).
 */
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { releasedBases } from '@once-upon-a-diff/state/queues/backlog/card-state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';

/** The three signs, each asked of one card; a reader that cannot see a sign leaves it out. */
export interface ReleaseSigns {
  approvedStory?: (item: BacklogItem) => boolean;
  readyToShip?: (item: BacklogItem) => boolean;
  prApproved?: (item: BacklogItem) => boolean;
}

/** The ids of the open cards released for review: those a sign names, counted through `releasedBases` (a stack frees one step at a time). */
export function releasedForReview(items: BacklogItem[], signs: ReleaseSigns): Set<string> {
  const { approvedStory, readyToShip, prApproved } = signs;
  const signaled = new Set(
    items
      .filter((item) => !!(approvedStory?.(item) || readyToShip?.(item) || prApproved?.(item)))
      .map((item) => item.id),
  );
  return releasedBases(items, signaled);
}

/** Whether a story (a local story's branch and repo) is the one of a card: the same branch, in the same repo when both say one. */
export const isStoryOfCard = (
  story: { branch?: string | null; repo?: string | null },
  item: Pick<BacklogItem, 'branch' | 'repo'>,
): boolean =>
  !!item.branch &&
  story.branch === item.branch &&
  (!item.repo || !story.repo || sameRepo(story.repo, item.repo));
