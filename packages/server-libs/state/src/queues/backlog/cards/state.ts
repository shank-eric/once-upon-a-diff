/** Callers read a card through these, never `state === 'dropped'`; only the fold reads fields raw (test/card-state-guard.test.ts). */
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { shippedAtMs, shippedPast, shippedWithin } from '@once-upon-a-diff/terms/shipped';
import type { BacklogItem } from '../types.ts';

/** Where a card stands on its own record: dropped beats landed beats on hold beats someday beats started beats open. */
export type CardStanding = 'open' | 'started' | 'onhold' | 'someday' | 'landed' | 'dropped';

/** A card of source agent, session, pr or story is stored and found by id, and shown by nothing until the board reads it (ADR-29). */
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

/** Whether the card's slate was ever wiped (reopened or set aside as someday). */
export const wasReset = (item: Pick<BacklogItem, 'reset_at'>): boolean =>
  !Number.isNaN(resetAtMs(item));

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

/** The repo and branch the card's work is recorded on (an `attach`, or the `start` that named its branch), or null: never read from a state, a time or a name. */
export const attachedTo = (
  item: Pick<BacklogItem, 'attached'>,
): { repo: string | null; branch: string } | null => item.attached ?? null;

/** Whether the card is linked to work: the one join of a card to its work card (`cardRiddenOn` on `attachedTo`). A hold or someday mark does not end it. */
export const isAttached = (item: Pick<BacklogItem, 'attached'>): boolean => !!attachedTo(item);

/** A someday card stays in Someday while attached and rides again when it leaves someday; a hold does not stop it. */
export const joinsWork = (
  item: Pick<BacklogItem, 'attached' | 'state' | 'landed_at' | 'hold'> & { someday?: boolean },
): boolean => isAttached(item) && standingOf({ ...item, someday: !!item.someday }) !== 'someday';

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

/** A card's own sign counts only when it is not itself held for an unreleased base, so a stack frees one step at a time. */
export function releasedBases<
  T extends Pick<BacklogItem, 'id' | 'state' | 'landed_at' | 'waits_for'>,
>(items: T[], signaled: ReadonlySet<string>): Set<string> {
  const released = new Set<string>();
  const releasedAt = (item: T, seen: Set<string>): boolean => {
    if (isClosed(item) || !signaled.has(item.id) || seen.has(item.id)) {
      return false;
    }
    const base = waitsOn(item, items);
    return !base || releasedAt(base, new Set(seen).add(item.id));
  };
  for (const item of items) {
    if (releasedAt(item, new Set())) {
      released.add(item.id);
    }
  }
  return released;
}

export function holdsFor<T extends Pick<BacklogItem, 'id' | 'state' | 'landed_at'>>(
  item: Pick<BacklogItem, 'waits_for'>,
  items: T[],
  released: ReadonlySet<string>,
): T | null {
  const other = waitsOn(item, items);
  return other && !released.has(other.id) ? other : null;
}

/** When a closed card closed (drop time, else landing time), in ms; NaN when it has neither. */
export const closedAtMs = (item: Pick<BacklogItem, 'dropped_at' | 'landed_at'>): number =>
  Date.parse(item.dropped_at ?? item.landed_at ?? '');

export const shippedHours = (): number => readSettings().board.doneHours;

/** With no landing or merge time, the time we first noticed the merge (`merge_noticed_at`, else `noticedMs`); null while the work has not shipped. */
export function shippedAt(
  item: Partial<Pick<BacklogItem, 'landed_at' | 'merge_noticed_at'>>,
  links: { merged: boolean; merged_at: string | null } | undefined,
  noticedMs: number,
): number | null {
  const landedMs = shippedAtMs(item.landed_at);
  if (!Number.isNaN(landedMs)) {
    return landedMs;
  }
  return links?.merged ? shippedAtMs(links.merged_at, item.merge_noticed_at, noticedMs) : null;
}

/** Whether a card's work shipped longer ago than the window: off the board. An unknown time is not past. */
export const isShippedPast = (atMs: number, nowMs: number, hours = shippedHours()): boolean =>
  shippedPast(atMs, nowMs, hours);

/** Whether a card's work shipped within the window: Done. An unknown time is not within. */
export const isShippedWithin = (atMs: number, nowMs: number, hours = shippedHours()): boolean =>
  shippedWithin(atMs, nowMs, hours);
