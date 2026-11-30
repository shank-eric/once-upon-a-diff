/** A Board for tests that never scans the real worktrees: worktreeRun is stubbed; `after(idleBoards)` waits out its background git looks. */
import { Board, noPrWatcher } from '@once-upon-a-diff/board/board/index';
import { registrySource } from '@once-upon-a-diff/board/sessions/sources';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';

const boards: Board[] = [];
export const idleBoards = () => Promise.all(boards.map((one) => one.idle()));
export const stubBoard = (home: string, now: () => Date = () => new Date()) => {
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now,
    worktreeRun: async () => ({ code: 1, stdout: '', timedOut: false }),
  });
  boards.push(board);
  return board;
};
