/**
 * What a card says about itself: the one home of the state questions a card answers (listed, dropped, landed, closed, on hold,
 * someday, where it stands, whether it rides on work). Callers read the card through these, never `state === 'dropped'` or `landed_at`
 * written out; only the fold in backlog.ts, which writes those fields, reads them raw (test/card-state-guard.test.ts).
 */
import type { BacklogItem } from './types.ts';

/** Where a card stands on its own record: dropped beats landed beats on hold beats someday beats started beats open. */
export type CardStanding = 'open' | 'started' | 'onhold' | 'someday' | 'landed' | 'dropped';

/**
 * Whether the Backlog column, the lists and the checks that decide what a card IS see it: a card someone added (or an agent's,
 * once adopted). The cards the first fact about some work made (`source` agent, session, pr, story) are stored and found by id,
 * and shown by nothing until the board reads them (ADR-29).
 */
export const isListed = (item: Pick<BacklogItem, 'source'>): boolean =>
  (item.source ?? 'backlog') === 'backlog';

/** Whether a card was dropped. */
export const isDropped = (item: Pick<BacklogItem, 'state'>): boolean => item.state === 'dropped';

/** Whether a card's work landed (dropped or not: use `standingOf` to tell them apart). */
export const isLanded = (item: Pick<BacklogItem, 'landed_at'>): boolean => !!item.landed_at;

/** Whether a card is dropped or its work landed: a closed card, whatever else it says. */
export const isClosed = (item: Pick<BacklogItem, 'state' | 'landed_at'>): boolean =>
  isDropped(item) || isLanded(item);

/** Whether a card is started (work under way on its record, landed or not). */
export const isStarted = (item: Pick<BacklogItem, 'state'>): boolean => item.state === 'started';

/** Whether a card is still open (not started, not dropped). */
export const isOpenState = (item: Pick<BacklogItem, 'state'>): boolean => item.state === 'open';

/** Whether a card is set aside for someday. */
export const isSomeday = (item: { someday?: boolean }): boolean => !!item.someday;

/** Whether the card is on hold: paused by hand, out of the board's columns, its work still counts. A done, a drop or a reopen ends it. */
export const isOnHold = (item: Pick<BacklogItem, 'hold'>): boolean => !!item.hold;

/** When the card's slate was last wiped (reopened or set aside as someday), in ms; NaN when it never was. A hold never counts. */
export const resetAtMs = (item: Pick<BacklogItem, 'reset_at'>): number =>
  item.reset_at ? Date.parse(item.reset_at) : NaN;

/** Where a card stands: one answer from its state, landing, hold and someday marks. */
export function standingOf(
  item: Pick<BacklogItem, 'state' | 'landed_at' | 'hold' | 'someday'>,
): CardStanding {
  if (isDropped(item)) {
    return 'dropped';
  }
  if (isLanded(item)) {
    return 'landed';
  }
  if (isOnHold(item)) {
    return 'onhold';
  }
  if (isSomeday(item)) {
    return 'someday';
  }
  return isStarted(item) ? 'started' : 'open';
}

/** The word a card shows for its state: `done` once its work landed (a dropped card keeps `dropped`), else its state. */
export const displayStateOf = (item: Pick<BacklogItem, 'state' | 'landed_at'>): string =>
  isLanded(item) && !isDropped(item) ? 'done' : item.state;

/** Whether an item's work is under way: started, or an open one that landed or has a PR (and is not set aside). Needs a branch. */
export function ridesOnWork(
  item: Pick<BacklogItem, 'state' | 'branch' | 'landed_at' | 'pr' | 'someday'>,
): boolean {
  if (!item.branch) {
    return false;
  }
  return (
    isStarted(item) || (isOpenState(item) && (isLanded(item) || (!!item.pr && !isSomeday(item))))
  );
}

/** Whether an open card that was reopened (or set aside) with a PR stays off that PR's work card because the PR is a draft. */
export function yieldsToDraftPr(
  item: Pick<BacklogItem, 'state' | 'landed_at' | 'pr' | 'reset_at'>,
  prCard: { pr?: { draft?: boolean } | null },
): boolean {
  return isOpenState(item) && !isLanded(item) && !!item.pr && !!item.reset_at && !!prCard.pr?.draft;
}

/** The card this one waits for, while that card is still open (unknown, landed and dropped read as no wait: the mark clears itself). */
export function waitsOn<T extends Pick<BacklogItem, 'id' | 'state' | 'landed_at'>>(
  item: Pick<BacklogItem, 'waits_for'>,
  items: T[],
): T | null {
  const other = item.waits_for
    ? items.find((candidate) => candidate.id === item.waits_for)
    : undefined;
  return other && !isClosed(other) ? other : null;
}

/** When a closed card closed (drop time, else landing time), in ms; NaN when it has neither. */
export const closedAtMs = (item: Pick<BacklogItem, 'dropped_at' | 'landed_at'>): number =>
  Date.parse(item.dropped_at ?? item.landed_at ?? '');
