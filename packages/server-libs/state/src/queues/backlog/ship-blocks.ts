import { waitsOn } from './cards/state.ts';
import type { BacklogItem } from './types.ts';

/** One commit of a batch about to ship, in order, with the ids of the cards it carries (the cards `landItems` matches to it). */
export interface ShipStep {
  sha: string;
  cards: string[];
}

/** A commit that cannot ship yet: its card waits (`backlog after`) for a base that is neither landed nor shipping earlier in the batch. */
export interface ShipBlock {
  sha: string;
  card: BacklogItem;
  base: BacklogItem;
}

/**
 * The commits of a batch that must not ship: one whose card waits for an open base (`waitsOn`: not landed, not dropped) that no earlier
 * commit of the batch carries. A base later in the batch does not count, and a commit no card matches is allowed. Pure: the caller matches
 * commits to cards (`shipBlockedBy`).
 */
export function blockedShips(items: BacklogItem[], steps: ShipStep[]): ShipBlock[] {
  const shipping = new Set<string>();
  const blocked: ShipBlock[] = [];
  for (const { sha, cards } of steps) {
    for (const card of items.filter((item) => cards.includes(item.id))) {
      const base = waitsOn(card, items);
      if (base && !shipping.has(base.id)) {
        blocked.push({ sha, card, base });
      }
    }
    for (const id of cards) {
      shipping.add(id);
    }
  }
  return blocked;
}
