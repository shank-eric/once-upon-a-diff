import type { BoardColumn } from '@once-upon-a-diff/contracts/types';

/** The name the board shows for each column (the web's columns/layout.ts keeps the same labels, pinned by a test); Idle is a lane with no heading, so it is named for status only. */
export const COLUMN_LABELS: Record<BoardColumn, string> = {
  backlog: 'Backlog',
  thinking: 'Thinking',
  working: 'Working',
  checks: 'Agent checks',
  hold: 'On hold',
  waiting: 'Waiting',
  research: 'Research',
  ready: 'Ready for your review',
  ship: 'Ready to ship',
  error: 'Error',
  pr_open: 'PR open',
  back: 'Back to you',
  done: 'Done',
  idle: 'Idle',
};

/** Where a card with runs goes. `when` is the latest time that decided it (for the card's "since"); `tried` marks a card sent back to Backlog. */
export interface CardPhase {
  column: BoardColumn;
  when: number | null;
  tried: boolean;
  /** the key into PHASE_ROWS of the row that decided it: `once-upon card status` prints it */
  row: PhaseRow;
  /** row 6 only: Working because the branch moved past the run's commit, with no run behind the tip (the card says "changed outside a run") */
  outside?: { tip: string; path: string };
  /** row 1 parked on your story review only: no critic has passed or been skipped, so an agent still has checking to do (never On hold) */
  criticOwed?: true;
  /** rows 1 (parked Ready), 5a and 6 only: the latest critic's findings are still open, `left` for the reader (`agent left`) or `lapsed` (silent past STALE_MS, never handled) */
  findings?: 'left' | 'lapsed';
  /** rows 5 and 6 only: the latest fix was a conflict fix that kept the approval and no critic has finished since: an approved story waits in Agent checks, not Ready to ship (`placedColumn`) */
  uncheckedFix?: true;
}

/** The rows of the table `cardPhase` reads, one line each: the doc comment on `cardPhase` in phase/index.ts and `once-upon card status` both say it from here. */
export const PHASE_ROWS = {
  '1': 'a work run is open: waiting (a question, unless a later work run finished done) is Waiting, parked on your story review is Ready, plan is Agent checks, running or fixing is Working',
  '1r': "a card marked research (no code) has a research run open: running is Working, waiting (a question) is Waiting, whatever branch the card has; the run's done hand-back lands it (row 7), failed or stopped leaves it as it was",
  '1b': 'set aside after its last run: a reopen or someday newer than every run on the card (a beat included) is Backlog; a new run after it ends this',
  '2': 'a critic is open (one parked on a question too): Agent checks',
  '3': 'the latest work run failed (Error) or stopped (back in Backlog, tried), unless the card is built on a commit a run recorded (then an acked or stopped run reads rows 4 to 6)',
  '3b': 'a storyteller is running: Agent checks; one parked on a question of its own (not your story review) is Waiting, unless its session is dead (silent for a day): then it holds nothing',
  '3c': 'built, and a helper run is running with a beat in the last hour (a test run, a read-only check): Agent checks; a helper alone on a card that is not built, or one finished or silent for an hour, holds nothing',
  '4': 'fixes are due: the latest critic finished with findings after the latest work run: Agent checks until a fix run opens, unless the editor marked the findings left for the reader (`agent left`) or they lapsed (silent past STALE_MS): they then stay on the card as the tag `left` or `lapsed`',
  '5': 'built, and no critic has passed (none yet, or the latest failed, stopped or died), with no skip recorded: Agent checks (the next actor is a session: start an author, start a critic, or rerun it; you may skip the critic), even when the card waits for another card',
  '5a': 'built and checked (a critic passed, or the critic is skipped), and the card is held for another card that is still open and not released for review, i.e. not approved (`backlog after`): On hold, labeled "waits for <title>"; it moves on by itself when that card is approved (then only shipping waits) or lands',
  '6': 'built, with a branch: an open PR is PR open; pushed with no PR is Ready to ship; else Ready for your review, or Working when the board sees the branch moved past the commit its run finished at (a repo whose settings say skips_review: Ready to ship)',
  '7': 'no branch, or landed (`backlog done`): Done for the Done hour after the work ended or landed, then off the board',
} as const;

export type PhaseRow = keyof typeof PHASE_ROWS;
