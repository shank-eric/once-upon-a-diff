import { isClosed, isDropped } from './card-state.ts';
import { DROP_KEYS } from './fold-step.ts';
import type { BacklogFold, BacklogStep, DropSnapshot } from './fold-step.ts';
import type { BacklogEvent, BacklogItem } from './types.ts';

// card-state-fold:start (the reducer writes state, landed_at and the marks, so it reads them raw)
export const notDropped = (item: BacklogItem | undefined): item is BacklogItem =>
  !!item && item.state !== 'dropped';

/** A card whose work has not landed and is not dropped: an open or started one. */
export const notLanded = (item: BacklogItem | undefined): item is BacklogItem =>
  notDropped(item) && !isClosed(item);

/** A hold ends: the flag, its reason and its time go together. */
export function releaseHold(item: BacklogItem): void {
  item.hold = false;
  item.hold_reason = null;
  item.hold_at = null;
}

export function foldHold({ event, item, when }: BacklogStep<'hold'>): void {
  if (!notLanded(item)) {
    return;
  }
  if (event.on === false) {
    releaseHold(item);
    return;
  }
  item.hold = true;
  item.hold_reason = event.reason || null;
  item.hold_at = when;
}

export function foldSkipCritic({ event, item }: BacklogStep<'skip_critic'>): void {
  if (notDropped(item)) {
    item.critic_skipped = event.on !== false;
  }
}

export function foldResearch({ event, item }: BacklogStep<'research'>): void {
  if (notDropped(item)) {
    item.research = event.on !== false;
  }
}

export function foldAfter({ event, item }: BacklogStep<'after'>): void {
  if (notDropped(item)) {
    item.waits_for = event.other || null;
  }
}

export function foldSomeday({ fold, event, item, when }: BacklogStep<'someday'>): void {
  if (item && item.state === 'open' && !item.landed_at) {
    item.someday = event.on !== false;
    fold.marks.set(item.id, {
      ...fold.marks.get(item.id),
      someday: item.someday ? when : undefined,
    });
  }
}

export function foldDrop({ fold, event, item, when }: BacklogStep<'drop'>): void {
  if (item) {
    const snapshot = Object.fromEntries(
      DROP_KEYS.filter((key) => Object.hasOwn(item, key)).map((key) => [key, item[key]]),
    ) as DropSnapshot;
    fold.drops.set(item.id, [...(fold.drops.get(item.id) ?? []), snapshot]);
    item.state = 'dropped';
    item.dropped_at = event.closed_at || when;
    item.someday = false;
    releaseHold(item);
  }
}

/** A dropped card goes back to what its latest drop found; one that is not dropped, or was never dropped, is left as it is. */
export function foldUndrop({ fold, item }: BacklogStep<'undrop'>): void {
  const snapshot = item && isDropped(item) ? fold.drops.get(item.id)?.pop() : undefined;
  if (!item || !snapshot) {
    return;
  }
  for (const key of DROP_KEYS) {
    if (Object.hasOwn(snapshot, key)) {
      Object.assign(item, { [key]: snapshot[key] });
    } else {
      delete item[key];
    }
  }
}

export function foldUnlink({ event, item }: BacklogStep<'unlink'>): void {
  if (notLanded(item) && item.worktree === event.worktree) {
    item.worktree = null;
  }
}

export function foldReopen({ fold, item, when }: BacklogStep<'reopen'>): void {
  if (!item || item.state !== 'dropped') {
    return;
  }
  // back to an open item: the work it was started on no longer speaks for it, and it keeps its place in the order
  item.state = 'open';
  item.dropped_at = null;
  fold.marks.set(item.id, {
    ...fold.marks.get(item.id),
    reopened: when,
    someday: undefined,
  });
  item.attached = null;
  item.story = null;
  item.started_at = null;
  item.started_by = null;
  item.landed_at = null;
  item.landed_sha = null;
  item.landed_outcome = null;
  item.branch = fold.added.get(item.id)?.branch ?? null;
  item.repo = fold.added.get(item.id)?.repo ?? null;
  releaseHold(item);
  item.critic_skipped = false;
  item.someday = false;
}

export function foldEdit({ fold, event, item }: BacklogStep<'edit'>): void {
  if (!notLanded(item)) {
    return;
  }
  // only the fields the event carries change (a note or repo of '' clears it); a title is never blanked.
  // A started card takes the story only: its title, note and repo stay what its work began with
  if (item.state === 'open') {
    editOpen(fold, event, item);
  }
  if (typeof event.story === 'string') {
    item.story = event.story || null;
  }
}

/** The title, note and repo an edit sets on an open card. */
function editOpen(
  fold: BacklogFold,
  event: Extract<BacklogEvent, { op: 'edit' }>,
  item: BacklogItem,
): void {
  if (event.title) {
    item.title = event.title;
  }
  if (typeof event.note === 'string') {
    item.note = event.note || null;
  }
  if (typeof event.repo === 'string') {
    item.repo = event.repo || null;
    // a reopen goes back to the repo the item has now, not the one it was added with
    fold.added.set(item.id, { branch: fold.added.get(item.id)?.branch ?? null, repo: item.repo });
  }
}

/** Where a moved card goes in the order (the card is already out of it): an edge, or before another card. */
function placeFor(order: string[], event: Extract<BacklogEvent, { op: 'move' }>): number {
  if (!event.edge) {
    return order.indexOf(event.before as string);
  }
  return event.edge === 'top' ? 0 : order.length;
}

export function foldMove({ fold, event, item }: BacklogStep<'move'>): void {
  if (!item) {
    return;
  }
  const { order } = fold;
  // a target that is gone or unknown leaves the item where it was
  const target = event.before ? order.indexOf(event.before) : -1;
  if (event.edge || (target >= 0 && event.before !== item.id)) {
    order.splice(order.indexOf(item.id), 1);
    order.splice(placeFor(order, event), 0, item.id);
  }
}
// card-state-fold:end
