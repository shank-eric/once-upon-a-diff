import { waitFor } from '@once-upon-a-diff/test-kit/wait';

type Settling = {
  idle(capMs?: number): Promise<boolean>;
  refresh(): void;
  snapshot(): Promise<unknown>;
};

/** idle() gave up at its cap: a look or the scan is still pending, so a build now is not the settled board. */
export class BoardNeverIdleError extends Error {
  constructor() {
    super(
      'board.idle() hit its cap with a look or the scan still pending: the board has not settled',
    );
    this.name = 'BoardNeverIdleError';
  }
}

/**
 * A board the background looks and the worktree scan have finished with: rebuilt until `idle()` drains and two builds in a
 * row are byte-equal, so a golden is the settled board and not whichever build came first (a look's answer lands whenever the
 * machine gets to it). A capped idle throws `BoardNeverIdleError` rather than recording a board that is still changing.
 */
export async function settled(board: Settling, capMs = 10_000): Promise<unknown> {
  const drain = async () => {
    if (!(await board.idle(capMs))) {
      throw new BoardNeverIdleError();
    }
  };
  let last = '';
  let latest: unknown;
  await waitFor(
    async () => {
      await drain();
      board.refresh();
      latest = await board.snapshot();
      await drain();
      const now = JSON.stringify(latest);
      const same = now === last;
      last = now;
      return same;
    },
    { label: 'the board to settle' },
  );
  return latest;
}
