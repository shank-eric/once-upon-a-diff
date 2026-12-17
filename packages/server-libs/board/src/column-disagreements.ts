import type { BoardColumn } from '@once-upon-a-diff/contracts/types';

/** One way the board's column for a stored card may differ from `cardPhase`'s (state/src/queues/backlog/phase/index.ts) for the same card. */
export interface ColumnDisagreement {
  /** the column `columnOf` (or the backlog card's own place) gave the card the board shows for it */
  board: BoardColumn;
  /** the column `cardPhase` gives the card from its runs: `off` when it returns null (the card is off the board) */
  phase: BoardColumn | 'off';
  why: string;
  /** still a difference when the files name the card's column (the story, a run, the PR as the board read them), not only its runs */
  files?: true;
}

/**
 * The written list of every pair of columns a stored card may have on the board and from its runs. `cardPhase` reads only the card's
 * runs, branch facts and the repo's setting; `columnOf` also reads the story, the PR and the sessions, so these pairs are where the
 * second knows what the first cannot. Any other pair is a bug in one of the two: bridge/test/board-snapshot.test.ts compares them
 * over every board world, so a new pair needs a row here, with its reason.
 */
export const ALLOWED_COLUMN_DISAGREEMENTS: readonly ColumnDisagreement[] = [
  {
    board: 'ship',
    phase: 'ready',
    why: 'a local story approved for its head is Ready to ship; the runs know nothing of approvals',
  },
  {
    board: 'back',
    phase: 'pr_open',
    why: 'a PR with something asked of you (a review requested, a comment since you last looked) is Back to you; the runs know only that the PR is open',
    files: true,
  },
  {
    board: 'idle',
    phase: 'off',
    why: 'the card left the board after its Done hour (phase null); a session or branch card still on its work stays, as a card of its own',
  },
  {
    board: 'ready',
    phase: 'hold',
    why: 'a card held for a base whose approving PR review frees it (world 48): the board reads the review from GitHub, the files (`card status`) do not, so they keep it held',
    files: true,
  },
  {
    board: 'ready',
    phase: 'checks',
    why: 'a built card with a local story you have not reviewed is Ready for your review whatever its critic owes (world 11): the story is yours to read; only a `backlog after` wait moves it to Agent checks, and a card with no story is in Agent checks',
  },
];

/** Whether the board may add this column to the one the files give a stored card (`card status`): only the rows marked `files`. */
export function isAllowedFileDisagreement(board: BoardColumn, files: BoardColumn): boolean {
  return ALLOWED_COLUMN_DISAGREEMENTS.some(
    (row) => row.files && row.board === board && row.phase === files,
  );
}

/** Whether the board and the card's runs may put it in these two columns (`ALLOWED_COLUMN_DISAGREEMENTS`). */
export function isAllowedColumnDisagreement(
  board: BoardColumn,
  phase: BoardColumn | 'off',
): boolean {
  return ALLOWED_COLUMN_DISAGREEMENTS.some((row) => row.board === board && row.phase === phase);
}
