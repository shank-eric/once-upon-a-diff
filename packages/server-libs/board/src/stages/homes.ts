/**
 * Where each stored card is shown (ADR-29): the board joins a card to its work, its sessions and its agents by the card's id, not by
 * the name of a branch. A card's home is the work card whose `Work.card` is its id (works.ts `assignCards`), else the session card its
 * session's runs put on its branch (sessions.ts). A card with no home is on the card its recorded attach names (`cardRiddenOn`), else
 * on none: no repo and branch name is matched at read time.
 */
import { cardRiddenOn } from '@once-upon-a-diff/state/queues/backlog/index';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/card-state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import type { Work } from './types.ts';

export interface Homes {
  /** a stored card's id -> the work or session card it is shown on */
  byCard: Map<string, BoardCard>;
}

/** No homes: a card's own runs are none, and the other joins read the card's recorded attach. */
export const NO_HOMES: Homes = { byCard: new Map() };

/** The homes of this build's cards: the works first (a card with a work and a session is on the work), then the sessions it holds. */
export function cardHomes(
  works: Map<string, Work>,
  cards: BoardCard[],
  joinedSessionCards: Map<string, BoardCard>,
): Homes {
  const byCard = new Map<string, BoardCard>();
  const shown = new Map(cards.map((card) => [card.id, card]));
  for (const work of works.values()) {
    const card = work.card ? shown.get(work.key) : undefined;
    if (work.card && card && !byCard.has(work.card)) {
      byCard.set(work.card, card);
    }
  }
  for (const [id, card] of joinedSessionCards) {
    if (!byCard.has(id)) {
      byCard.set(id, card);
    }
  }
  return { byCard };
}

/**
 * The card on `cards` that stored card `id` rides on: its home, else the work or session card its recorded attach (or its own PR)
 * names (`cardRiddenOn`), else none.
 */
export function homeOf(
  homes: Homes,
  id: string,
  item: Pick<BacklogItem, 'attached' | 'pr'>,
  cards: BoardCard[],
): BoardCard | undefined {
  const own = homes.byCard.get(id);
  if (own && cards.includes(own)) {
    return own;
  }
  return cardRiddenOn(item, cards);
}

/** The stored card a board card is the home of (the work's own first), else the item whose recorded attach puts it there (`homeOf`), or undefined when none is recorded. */
export function storedCardOf(
  homes: Homes,
  card: BoardCard,
  { items = [], cards = [card] }: { items?: BacklogItem[]; cards?: BoardCard[] } = {},
): string | undefined {
  return (
    [...homes.byCard].find(([, home]) => home === card)?.[0] ??
    items.find((item) => !isClosed(item) && homeOf(homes, item.id, item, cards) === card)?.id
  );
}

/**
 * The card an item that rides on work (`joinsWork`) sits on: the one its recorded attach names (`cardRiddenOn`: its PR's own card, else
 * the repo and branch it recorded). The board's name match (`homes`) never decides it: an `item.branch` that differs from the attach never wins.
 */
export function ridingHomeOf(item: BacklogItem, cards: BoardCard[]): BoardCard | undefined {
  return cardRiddenOn(item, cards);
}
