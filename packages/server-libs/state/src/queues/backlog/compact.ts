/* Pure: plans from the lines and returns lines; the rules for what goes are in ADR-26 (Compaction). */
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { foldBacklogEvents } from './index.ts';
import type { BacklogItem } from './types.ts';
import { closedAtMs, isClosed, isListed, isOnHold, isSomeday } from './cards/state.ts';
import type { BacklogEvent } from './types.ts';

const parse = (line: string): BacklogEvent | null => {
  try {
    return readBacklogEvent(JSON.parse(line)) ?? null;
  } catch {
    return null;
  }
};

/** Whether the card is done or dropped, and was at or before the time. */
const isDoneLongAgo = (item: BacklogItem, cutoffMs: number): boolean =>
  isClosed(item) && closedAtMs(item) <= cutoffMs;

/** The lines to keep, in the file's order. `cutoffMs` is the time before which a card is idle or closed; `named` tells a card some retained run names. */
export function compactBacklogLines(lines: string[], options: CompactOptions): string[] {
  return planBacklogLines(lines, options).kept;
}

interface ListedRule {
  cutoffMs: number;
  /** whether a run still going names the card */
  openRun: (id: string) => boolean;
  /** whether the card's branch is gone or merged (or it has none) and its story is approved or landed (or it has none) */
  settled: (item: BacklogItem) => boolean;
}

interface CompactOptions {
  cutoffMs: number;
  named: (id: string) => boolean;
  /** whether a session (its full id) is still running; with none, no session is */
  live?: (session: string) => boolean;
  /** the rule for a card someone added; without it such a card stays whole */
  listed?: ListedRule;
}

interface EventFacts {
  latest: Map<string, number>;
  target: Set<string>;
}

function eventFacts(events: (BacklogEvent | null)[]): EventFacts {
  const latest = new Map<string, number>(); // a card's latest event time
  const target = new Set<string>(); // the cards a move names
  for (const event of events) {
    if (!event) {
      continue;
    }
    const when = Date.parse(event.at ?? '');
    if (Number.isFinite(when)) {
      latest.set(event.id, Math.max(latest.get(event.id) ?? -Infinity, when));
    }
    if (event.op === 'move' && event.before) {
      target.add(event.before);
    }
  }
  return { latest, target };
}

function listedGoes(
  item: BacklogItem,
  listed: ListedRule | undefined,
  target: Set<string>,
): boolean {
  if (!listed || target.has(item.id) || !isDoneLongAgo(item, listed.cutoffMs)) {
    return false;
  }
  return !listed.openRun(item.id) && listed.settled(item);
}

function isIdleAgentCard(item: BacklogItem, idle: boolean, running: boolean): boolean {
  const byAgentOrSession = item.source === 'agent' || item.source === 'session';
  const claimed = isOnHold(item) || isSomeday(item);
  return byAgentOrSession && !claimed && !item.pr && !item.story && idle && !running;
}

function cardGoes(item: BacklogItem, facts: EventFacts, options: CompactOptions): boolean {
  const { cutoffMs, named, live = () => false, listed } = options;
  const { latest, target } = facts;
  if (isListed(item)) {
    return listedGoes(item, listed, target);
  }
  if (named(item.id) || target.has(item.id)) {
    return false;
  }
  if (isDoneLongAgo(item, cutoffMs)) {
    return true;
  }
  const idle = (latest.get(item.id) ?? Infinity) < cutoffMs;
  const running = item.source === 'session' && !!item.session && live(item.session);
  return isIdleAgentCard(item, idle, running);
}

/** The lines to keep, and the lines of the cards that go (for the archive), each in the file's order. */
export function planBacklogLines(
  lines: string[],
  options: CompactOptions,
): { kept: string[]; archived: string[] } {
  const events = lines.map(parse);
  const items = foldBacklogEvents(events.flatMap((event) => event ?? []));
  const facts = eventFacts(events);
  for (const item of items) {
    if (item.waits_for && !isClosed(item)) {
      facts.target.add(item.waits_for);
    }
  }
  const goes = new Set<string>();
  for (const item of items) {
    if (cardGoes(item, facts, options)) {
      goes.add(item.id);
    }
  }
  const archived = (index: number) => {
    const event = events[index];
    return !!event && goes.has(event.id);
  };
  return {
    kept: lines.filter((_, index) => !archived(index)),
    archived: lines.filter((_, index) => archived(index)),
  };
}
