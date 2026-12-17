import { formatTime } from '@once-upon-a-diff/foundation/settings';
import {
  displayStateOf,
  isClosed,
  isListed,
  isOnHold,
  isSomeday,
  shippedAt,
  standingOf,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { liveCardIds } from '@once-upon-a-diff/state/queues/backlog/implicit';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { out } from '../output.ts';
import type { CliOpts } from '../types.ts';
import type { Call } from './backlog-call.ts';

/** the state the CLI reports: done once it landed (the store keeps started or open), unless it was dropped after */
const reported = (item: BacklogItem): string => {
  if (item.implicit) {
    return 'implicit';
  }
  return displayStateOf(item);
};

/** the reported state (marked when the card is on hold or someday) */
const stateOf = (item: BacklogItem): string => {
  const state = reported(item);
  const marks = [isOnHold(item) && 'on hold', isSomeday(item) && 'someday'].filter(Boolean);
  return marks.length ? `${state} (${marks.join(', ')})` : state;
};

/** an item as `show` and `list --json` print it, with its reported state */
const shown = (item: BacklogItem) => ({ ...item, state: reported(item) });

function describe(item: BacklogItem, home: string): string {
  const where = [item.repo, item.branch].filter(Boolean).join(' ');
  return [item.id, stateOf(item), where || '-', item.title, formatTime(item.added_at, home)].join(
    '\t',
  );
}

const numbered = (items: BacklogItem[], home: string): string[] =>
  items.map((item, index) => `${index + 1}\t${describe(item, home)}`);

/** `list --implicit`: only the implicit cards, the live ones (a run open), or every one with --all. */
function listImplicit({ home, opts, implicit }: Call) {
  const live = liveCardIds(new AgentRegistry(home).agents(), Date.now());
  const cards = implicit().filter((item) => opts.all || live.has(item.id));
  if (opts.json) {
    return out(JSON.stringify(cards, null, 2));
  }
  return out(cards.length ? numbered(cards, home).join('\n') : 'No implicit cards.');
}

/** The cards `list` prints: the main list, the Someday section only with --someday, everything with --all (someday cards marked in place). */
function listedItems(opts: CliOpts, all: BacklogItem[], later: BacklogItem[]): BacklogItem[] {
  if (opts.someday) {
    return later;
  }
  return opts.all ? all : all.filter((item) => !isSomeday(item));
}

function listText(
  { home, opts }: Call,
  shownItems: BacklogItem[],
  { items, later }: { items: number; later: BacklogItem[] },
): string {
  // in the board's order, numbered
  const lines = numbered(shownItems, home);
  if (opts.someday) {
    return later.length
      ? [`Someday (${later.length})`, ...lines].join('\n')
      : 'Nothing is someday.';
  }
  if (later.length && !opts.all) {
    lines.push(`Someday (${later.length})`);
  }
  return items || later.length ? lines.join('\n') : 'No backlog items.';
}

export function list(call: Call) {
  const { opts, store, implicit } = call;
  if (opts.implicit) {
    return listImplicit(call);
  }
  const all = store.listed().filter((item) => opts.all || reported(item) === 'open');
  // the Someday section is collapsed: out of the main list, and printed (expanded) only by --someday
  const later = all.filter(isSomeday);
  const items = listedItems(opts, all, later);
  // --all is every card, the implicit ones too (marked)
  const shownItems = opts.all && !opts.someday ? [...items, ...implicit()] : items;
  if (opts.json) {
    return out(JSON.stringify(shownItems.map(shown), null, 2));
  }
  return out(listText(call, shownItems, { items: items.length, later }));
}

/** A card as `dump` prints it: every stored field, then what cards/state.ts derives from them (the fold's answers, not the log's). */
function folded(item: BacklogItem) {
  const shipped = shippedAt(item, undefined, NaN);
  return {
    ...item,
    standing: standingOf(item),
    display_state: displayStateOf(item),
    listed: isListed(item),
    closed: isClosed(item),
    shipped_at: shipped === null ? null : new Date(shipped).toISOString(),
  };
}

/** `dump [--json] [ID...]`: every card the log folds to (the ones agents made too), or only those named. */
export function dump({ opts, words, store }: Call) {
  const all = store.items();
  const cards = words.length ? words.map((id) => all.find((one) => one.id === id)) : all;
  const missing = words.filter((_, index) => !cards[index]);
  if (missing.length) {
    throw new Error(`no card ${missing.join(', ')}`);
  }
  const rows = cards.filter((one): one is BacklogItem => !!one).map(folded);
  if (opts.json) {
    return out(JSON.stringify(rows, null, 2));
  }
  return out(
    rows
      .map((row) =>
        [
          row.id,
          row.standing,
          row.display_state,
          row.listed ? 'listed' : 'unlisted',
          row.shipped_at ?? '-',
          row.title,
        ].join('\t'),
      )
      .join('\n') || 'No cards.',
  );
}

export function show({ words, implicit, found }: Call) {
  const card = implicit().find((one) => one.id === words[0]);
  return out(JSON.stringify(shown(card ?? found()), null, 2));
}
