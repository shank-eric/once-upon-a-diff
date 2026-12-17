/** The backlog's events folded into items: the reducer behind BacklogStore and the board. */
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { tailLog } from '@once-upon-a-diff/adapters/stores/fs/tail-log';
import { waitsOn } from './card-state.ts';
import {
  foldAfter,
  foldDrop,
  foldEdit,
  foldHold,
  foldMove,
  foldReopen,
  foldResearch,
  foldSkipCritic,
  foldSomeday,
  foldUndrop,
  foldUnlink,
  notDropped,
  notLanded,
  releaseHold,
} from './fold-ops.ts';
import type { BacklogFold, BacklogMarks, BacklogStep } from './fold-step.ts';
import type { BacklogEvent, BacklogItem } from './types.ts';

/** The events in a file's text, in order. Lines that aren't events are skipped. */
const parseBacklogEvents = (text: string): BacklogEvent[] =>
  jsonLines(text).flatMap((value) => readBacklogEvent(value) ?? []);

/** The events in backlog.jsonl, read once and then only as far as the file has grown (`tailLog`). The fold reads them and never changes one. */
export const backlogEventsIn = tailLog(parseBacklogEvents);

/** The items in a file's text: the events folded by id, oldest first. Lines that aren't events are skipped. */
export const foldBacklog = (text: string): BacklogItem[] =>
  foldBacklogEvents(parseBacklogEvents(text));

// card-state-fold:start (the reducer writes state, landed_at and the marks, so it reads them raw)
function newItem(event: BacklogStep<'add'>['event'], when: string, who: string): BacklogItem {
  return {
    id: event.id,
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
  };
}

function foldAdd({ fold, event, item, when, who }: BacklogStep<'add'>): void {
  if (item) {
    return;
  }
  const id = event.id;
  fold.order.push(id);
  fold.added.set(id, { branch: event.branch || null, repo: event.repo || null });
  fold.items.set(id, newItem(event, when, who));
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

function landEarlier(item: BacklogItem, landedAt: string): void {
  if (!item.landed_at || Date.parse(landedAt) < Date.parse(item.landed_at)) {
    item.landed_at = landedAt;
  }
}

function foldDone({ event, item, when }: BacklogStep<'done'>): void {
  // (an open item an agent works on is started by what the board finds, so it can land with no `start`)
  if (!item || (item.state !== 'started' && item.state !== 'open')) {
    return;
  }
  // landing is once: a later `done` can only move the time earlier (an earlier `merged_at`), and fills a sha only when none
  landEarlier(item, event.merged_at || when);
  item.landed_sha = item.landed_sha || event.sha || null;
  item.landed_outcome = item.landed_outcome || event.outcome || null;
  item.someday = false;
  releaseHold(item);
}

/** A fact learned about the work: only the fields the event carries are set, nothing else about the card moves. */
function setFacts(item: BacklogItem, event: BacklogStep<'link'>['event']): void {
  item.repo = event.repo || item.repo;
  item.branch = event.branch || item.branch;
  item.worktree = event.worktree || item.worktree;
  item.pr = event.pr || item.pr;
  item.story = event.story || item.story;
  item.session = event.session || item.session;
}

function foldLink({ event, item }: BacklogStep<'link'>): void {
  if (!notLanded(item)) {
    return;
  }
  setFacts(item, event);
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

/** A GitHub time as ISO, or null when it does not parse or is in the future (a clock skew is dropped, not an error). */
export function pastIso(stamp: string | null | undefined): string | null {
  const time = Date.parse(stamp ?? '');
  return Number.isFinite(time) && time <= Date.now() ? new Date(time).toISOString() : null;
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
  unlink: foldUnlink,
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
