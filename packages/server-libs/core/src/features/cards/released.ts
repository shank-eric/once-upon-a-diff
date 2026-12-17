/** The board and `card status` both call this, each passing the signs it can see (ADR-25). */
import { releasedBases } from '@once-upon-a-diff/state/queues/backlog/cards/state';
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

/** Whether a story is the one of a card: the card's story slot names it. */
export const isStoryOfCard = (story: { id: string }, item: Pick<BacklogItem, 'story'>): boolean =>
  !!item.story && item.story === story.id;
