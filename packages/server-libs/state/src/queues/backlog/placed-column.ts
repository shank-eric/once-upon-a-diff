import { isOpenRunState } from '@once-upon-a-diff/terms/run-states';
import type { BoardAgent, BoardCard } from '@once-upon-a-diff/contracts/types';
import { isClosed, isOnHold } from './cards/state.ts';
import type { CardPhase } from './phase/index.ts';
import type { BacklogItem } from './types.ts';

/** Whether a run keeps a held card in its column: open, and not just parked on a story review. */
export const keepsColumn = (run: { state: string; review?: boolean }): boolean =>
  isOpenRunState(run.state) && !run.review;

/**
 * The `on_hold` mark of the board card an on hold item sits on: its reason and when. None while a run on the card is live
 * (it stays in its column until that run ends, then moves to the On hold column). A run parked on your story review (`review`) is
 * waiting on you, not working: it does not keep the card out of On hold.
 */
export function onHoldMark(
  item: BacklogItem,
  views: BoardAgent[],
): { on_hold?: NonNullable<BoardCard['on_hold']> } {
  if (!isOnHold(item) || views.some(keepsColumn)) {
    return {};
  }
  return { on_hold: { reason: item.hold_reason ?? null, at: item.hold_at ?? null } };
}

/** The column a held card sits in: On hold, with its reason (`onHoldMark`). */
export const HOLD_COLUMN: BoardCard['column'] = 'hold';

/** The card an item waits for (`backlog after`); `released` when that card is released for review, so this one is not held and only shipping waits. */
export type CardWait = NonNullable<NonNullable<BoardCard['backlog']>['waits_for']>;

/**
 * Whether a card whose item waits for another card is On hold, and whether its story is ready to read: built and checked (phase row 5a),
 * or parked on your story review (row 1, Ready) with the base still open. A card with a critic owed (also one parked on its story), a run or an error is not (an agent has work).
 */
export function holdsForBase(phase: CardPhase | null | undefined): { story: boolean } | null {
  if (phase?.row === '5a') {
    return { story: false };
  }
  return phase?.row === '1' && phase.column === 'ready' && !phase.criticOwed
    ? { story: true }
    : null;
}

/** What the Hold / Release button needs of an item: on hold, or one `backlog hold` takes (a closed card has none). */
export function holdState(item: Pick<BacklogItem, 'state' | 'landed_at' | 'hold'>): {
  hold?: 'on' | 'off';
} {
  if (isClosed(item)) {
    return {};
  }
  return { hold: isOnHold(item) ? 'on' : 'off' };
}

/** Whether a card in `column` wears the findings tag (lapsed or left): not while it works, not once done. */
export function wearsFindingsTag(column: BoardCard['column']): boolean {
  return column !== 'working' && column !== 'done';
}

/** Columns a work card is in because nothing is running on it and nothing is asked of you on GitHub: the wait mark moves it to Agent checks (a run, a question, an error or a landing decides first). */
const IDLE_WORK_COLUMNS: BoardCard['column'][] = ['ready', 'ship', 'pr_open', 'idle', 'research'];

/**
 * The column a work card ends in once its own column (`column`: from its runs, story, PR and sessions) meets the marks on its item: a hold
 * mark with no run live (`held`, `onHoldMark`) is On hold; an item that waits for another card (`backlog after`) in an idle column is labeled
 * "waits for <title>", On hold when its runs leave nothing to an agent (`holdsForBase`), else Agent checks (a critic is owed, or a run's phase
 * says so; with no phase, as before), or keeps its column with "ships after <title>" once the base is released for review (only shipping waits).
 * The one rule the board's work cards and `once-upon card status` share.
 */
export function placedColumn(input: PlacedInput): PlacedColumn {
  const unchecked = input.phase?.uncheckedFix && input.column === 'ship' && !input.held;
  return unchecked
    ? { column: 'checks', detail: 'conflict fix not checked by a critic yet' }
    : placedByMarks(input);
}

type PlacedInput = {
  column: BoardCard['column'];
  held: boolean;
  waits?: CardWait;
  phase?: CardPhase | null;
};
type PlacedColumn = { column: BoardCard['column']; detail?: string; story_ready?: true };

function placedByMarks(input: PlacedInput): PlacedColumn {
  const { column, held, waits, phase } = input;
  if (held) {
    return { column: HOLD_COLUMN };
  }
  if (!waits || !IDLE_WORK_COLUMNS.includes(column)) {
    return { column };
  }
  if (waits.released) {
    return { column, detail: `ships after ${waits.title}` };
  }
  const forBase = holdsForBase(phase);
  return {
    column: forBase ? HOLD_COLUMN : 'checks',
    detail: `waits for ${waits.title}`,
    ...(forBase?.story ? { story_ready: true as const } : {}),
  };
}
