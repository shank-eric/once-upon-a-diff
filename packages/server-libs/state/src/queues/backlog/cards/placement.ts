import { isLanded, isShippedPast, isStarted, shippedAt } from './state.ts';
import type { CardPhase } from '../phase/index.ts';
import type { BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '../types.ts';

/** Where a backlog item sits on the board: its column, since when, and what the runs said of it. */
export interface Placement {
  column: BoardCard['column'];
  since: string | null;
  tried: boolean;
  outside: CardPhase['outside'];
  findings: CardPhase['findings'];
}

/** The place a card's runs put it (cardPhase): Working while the author runs, Agent checks at a plan stop, Waiting at a question, then by what it produced. */
function placeByPhase(item: BacklogItem, placed: CardPhase): Placement {
  let since: string | null = item.started_at ?? item.added_at ?? null;
  if (placed.column === 'backlog') {
    since = item.added_at || null;
  } else if (placed.when !== null) {
    since = new Date(placed.when).toISOString();
  }
  return {
    column: placed.column,
    since,
    tried: placed.tried,
    outside: placed.outside,
    findings: placed.findings,
  };
}

/** The place the runs give an item; null when the runs leave it out of the board. */
export function placeByRuns(
  item: BacklogItem,
  link: BoardStartedLinks | undefined,
  phases: Map<string, CardPhase | null>,
): Placement | null {
  if (phases.has(item.id) && !(isStarted(item) && (link?.merged || isLanded(item)))) {
    const placed = phases.get(item.id);
    return placed ? placeByPhase(item, placed) : null;
  }
  return {
    column: 'backlog',
    since: item.added_at || null,
    tried: false,
    outside: undefined,
    findings: undefined,
  };
}

/**
 * The place of a started item: Done (for `board_done_hours`) once its work landed or merged, else the place its runs gave it;
 * null when it is gone. Landed (`done`, a local deploy) is Done at that time, merged at its merge time, and a merge with no
 * time at the time we noticed it (`shippedAt`).
 */
export function placeStarted(
  item: BacklogItem,
  link: BoardStartedLinks | undefined,
  place: Placement,
  { nowMs, doneHours }: { nowMs: number; doneHours: number },
): Placement | null {
  const shippedMs = shippedAt(item, link, nowMs);
  if (shippedMs === null) {
    return place;
  }
  if (isShippedPast(shippedMs, nowMs, doneHours)) {
    return null;
  }
  return {
    ...place,
    column: 'done',
    tried: false,
    since: new Date(shippedMs).toISOString(),
  };
}
