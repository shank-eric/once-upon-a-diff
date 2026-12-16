/** The backlog's events folded into items: the reducer behind BacklogStore and the board. */
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { tailLog } from '@once-upon-a-diff/adapters/stores/fs/tail-log';
import { isClosed, isDropped, waitsOn } from './card-state.ts';
import type { BacklogEvent, BacklogItem } from './types.ts';

/** The events in a file's text, in order. Lines that aren't events are skipped. */
const parseBacklogEvents = (text: string): BacklogEvent[] =>
  jsonLines(text).flatMap((value) => readBacklogEvent(value) ?? []);

/** The events in backlog.jsonl, read once and then only as far as the file has grown (`tailLog`). The fold reads them and never changes one. */
export const backlogEventsIn = tailLog(parseBacklogEvents);

/** The items in a file's text: the events folded by id, oldest first. Lines that aren't events are skipped. */
export const foldBacklog = (text: string): BacklogItem[] =>
  foldBacklogEvents(parseBacklogEvents(text));

interface BacklogMarks {
  reopened?: string;
  someday?: string;
}

/** What the fold keeps while it reads the events. */
interface BacklogFold {
  items: Map<string, BacklogItem>;
  /** what each item was added with, which a reopen goes back to (a start overwrote the branch and the repo) */
  added: Map<string, { branch: string | null; repo: string | null }>;
  /** when each item was last reopened and set aside, which `reset_at` reads */
  marks: Map<string, BacklogMarks>;
  /** what each drop changed on its card, latest last, which an undrop puts back */
  drops: Map<string, DropSnapshot[]>;
  order: string[];
}

/** The fields a drop rewrites, as they stood (a key the card did not have is absent): an undrop sets them back. */
type DropSnapshot = Pick<
  BacklogItem,
  'state' | 'dropped_at' | 'someday' | 'hold' | 'hold_reason' | 'hold_at'
>;
const DROP_KEYS = ['state', 'dropped_at', 'someday', 'hold', 'hold_reason', 'hold_at'] as const;

/** One event applied to the card it names (`item`, undefined for an id no add made yet); each op takes the events that apply to its card and ignores the rest. */
interface BacklogStep<Op extends BacklogEvent['op'] = BacklogEvent['op']> {
  fold: BacklogFold;
  event: Extract<BacklogEvent, { op: Op }>;
  item: BacklogItem | undefined;
  when: string;
  who: string;
}

// card-state-fold:start (the reducer writes state, landed_at and the marks, so it reads them raw)
const notDropped = (item: BacklogItem | undefined): item is BacklogItem =>
  !!item && item.state !== 'dropped';

/** A card whose work has not landed and is not dropped: an open or started one. */
const notLanded = (item: BacklogItem | undefined): item is BacklogItem =>
  notDropped(item) && !isClosed(item);

function foldAdd({ fold, event, item, when, who }: BacklogStep<'add'>): void {
  if (item) {
    return;
  }
  const id = event.id;
  fold.order.push(id);
  fold.added.set(id, { branch: event.branch || null, repo: event.repo || null });
  fold.items.set(id, {
    id,
    title: event.title,
    note: event.note || null,
    repo: event.repo || null,
    branch: event.branch || null,
    added_by: who,
    added_at: when,
    state: 'open',
    source: event.source ?? 'backlog',
    worktree: event.worktree || null,
    pr: event.pr || null,
    story: event.story || null,
    session: event.session || null,
    attached: null,
    started_at: null,
    started_by: null,
    dropped_at: null,
    landed_at: null,
    landed_sha: null,
    landed_outcome: null,
    hold: false,
    critic_skipped: false,
    someday: false,
  });
}

function foldStart({ event, item, when, who }: BacklogStep<'start'>): void {
  // (a start that landed after a drop, from a writer that read before it, doesn't bring the item back)
  if (!notDropped(item)) {
    return;
  }
  // a start on a card already started and not landed is the same work on another branch (`backlog branch`): who started
  // it and when stand, as the board's elapsed time reads them
  const sameWork = item.state === 'started' && !item.landed_at && !!item.started_at;
  item.state = 'started';
  item.branch = event.branch;
  item.repo = event.repo || item.repo;
  // a start names its branch as a fact: an old card with no `attach` row stays linked to the work it started
  item.attached = { repo: item.repo, branch: event.branch, at: when };
  if (!sameWork) {
    item.started_at = when;
    item.started_by = who;
  }
  // a new start is new work: an earlier landing no longer speaks for it
  item.landed_at = null;
  item.landed_sha = null;
  item.landed_outcome = null;
  item.merge_noticed_at = null;
  item.someday = false;
}

/** The card's recorded link to its work; the latest wins (`backlog branch` moves it). A dropped card takes none. */
function foldAttach({ event, item, when }: BacklogStep<'attach'>): void {
  if (notDropped(item)) {
    item.attached = { repo: event.repo, branch: event.branch, at: when };
  }
}

function foldDone({ event, item, when }: BacklogStep<'done'>): void {
  // (an open item an agent works on is started by what the board finds, so it can land with no `start`)
  if (!item || (item.state !== 'started' && item.state !== 'open')) {
    return;
  }
  // landing is once: a later `done` can only move the time earlier (an earlier `merged_at`), and fills a sha only when none
  const landedAt = event.merged_at || when;
  if (!item.landed_at || Date.parse(landedAt) < Date.parse(item.landed_at)) {
    item.landed_at = landedAt;
  }
  item.landed_sha = item.landed_sha || event.sha || null;
  item.landed_outcome = item.landed_outcome || event.outcome || null;
  item.someday = false;
  releaseHold(item);
}

function foldLink({ event, item }: BacklogStep<'link'>): void {
  if (!notLanded(item)) {
    return;
  }
  // a fact learned about the work: only the fields the event carries are set, nothing else about the card moves
  item.repo = event.repo || item.repo;
  item.branch = event.branch || item.branch;
  item.worktree = event.worktree || item.worktree;
  item.pr = event.pr || item.pr;
  item.story = event.story || item.story;
  item.session = event.session || item.session;
  item.source = event.source ?? item.source;
  item.merge_noticed_at ??= event.merge_noticed_at ?? null;
}

/** An old row (nothing writes one now): its checkout is the card's until a `link` says another, and it ends someday. */
function foldClaim({ event, item }: BacklogStep<'claim'>): void {
  if (!notDropped(item)) {
    return;
  }
  item.worktree ??= event.worktree || null;
  item.someday = false;
}

/** A hold ends: the flag, its reason and its time go together. */
function releaseHold(item: BacklogItem): void {
  item.hold = false;
  item.hold_reason = null;
  item.hold_at = null;
}

function foldHold({ event, item, when }: BacklogStep<'hold'>): void {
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

function foldSkipCritic({ event, item }: BacklogStep<'skip_critic'>): void {
  if (notDropped(item)) {
    item.critic_skipped = event.on !== false;
  }
}

function foldResearch({ event, item }: BacklogStep<'research'>): void {
  if (notDropped(item)) {
    item.research = event.on !== false;
  }
}

/** Whether the chain of open waits (`waitsOn`) from `card` arrives at `id`: a mark on `id` for `card` would close a cycle. */
export function waitChainReaches(card: BacklogItem, id: string, items: BacklogItem[]): boolean {
  const seen = new Set<string>();
  let next: BacklogItem | null = card;
  while (next && !seen.has(next.id)) {
    if (next.id === id) {
      return true;
    }
    seen.add(next.id);
    next = waitsOn(next, items);
  }
  return false;
}

function foldAfter({ event, item }: BacklogStep<'after'>): void {
  if (notDropped(item)) {
    item.waits_for = event.other || null;
  }
}

function foldSomeday({ fold, event, item, when }: BacklogStep<'someday'>): void {
  if (item && item.state === 'open' && !item.landed_at) {
    item.someday = event.on !== false;
    fold.marks.set(item.id, {
      ...fold.marks.get(item.id),
      someday: item.someday ? when : undefined,
    });
  }
}

/** A GitHub time as ISO, or null when it does not parse or is in the future (a clock skew is dropped, not an error). */
export function pastIso(stamp: string | null | undefined): string | null {
  const time = Date.parse(stamp ?? '');
  return Number.isFinite(time) && time <= Date.now() ? new Date(time).toISOString() : null;
}

function foldDrop({ fold, event, item, when }: BacklogStep<'drop'>): void {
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
function foldUndrop({ fold, item }: BacklogStep<'undrop'>): void {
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

function foldReopen({ fold, item, when }: BacklogStep<'reopen'>): void {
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

function foldEdit({ fold, event, item }: BacklogStep<'edit'>): void {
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

function foldMove({ fold, event, item }: BacklogStep<'move'>): void {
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

/** How each op changes its card. */
const BACKLOG_STEPS: { [Op in BacklogEvent['op']]?: (step: BacklogStep<Op>) => void } = {
  add: foldAdd,
  start: foldStart,
  attach: foldAttach,
  done: foldDone,
  link: foldLink,
  claim: foldClaim,
  hold: foldHold,
  skip_critic: foldSkipCritic,
  research: foldResearch,
  after: foldAfter,
  someday: foldSomeday,
  drop: foldDrop,
  reopen: foldReopen,
  undrop: foldUndrop,
  edit: foldEdit,
  move: foldMove,
};

/** A mark counts while it stands: a start ends someday, and someday off ends its own. A hold is not one: it keeps the card's work. */
function resetAt(item: BacklogItem, mark: BacklogMarks): string | null {
  const times = [mark.reopened, item.someday ? mark.someday : undefined]
    .filter((time): time is string => !!time)
    .sort();
  return times.length ? times[times.length - 1] : null;
}

/** The items the events fold to, by id, oldest first. */
export function foldBacklogEvents(events: BacklogEvent[]): BacklogItem[] {
  const fold: BacklogFold = {
    items: new Map(),
    added: new Map(),
    marks: new Map(),
    drops: new Map(),
    order: [],
  };
  for (const event of events) {
    const step = BACKLOG_STEPS[event.op] as ((step: BacklogStep) => void) | undefined;
    step?.({
      fold,
      event,
      item: fold.items.get(event.id),
      when: event.at ?? '',
      who: event.by ?? 'cli',
    });
  }
  for (const [id, mark] of fold.marks) {
    const item = fold.items.get(id) as BacklogItem;
    item.reset_at = resetAt(item, mark);
  }
  return fold.order.map((id) => fold.items.get(id) as BacklogItem);
}
// card-state-fold:end
