/** What a Board takes besides its home, stories, review watcher and builds: the tests' own sources and the bridge's hooks. */
import { branchMovedPastAsync, runGitAsync } from '@once-upon-a-diff/adapters/git';
import { aheadOf } from '@once-upon-a-diff/core/features/publishing/pull-request';
import type { MergedCheck } from '@once-upon-a-diff/core/features/review/merged-pr';
import type { SpawnGate } from '../spawn-gate.ts';
import type { Runner } from '@once-upon-a-diff/adapters/os';
import { typeLine } from '@once-upon-a-diff/adapters/iterm';
import type { StatusSource } from '@once-upon-a-diff/adapters/status-source';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';

export interface BoardOptions {
  source?: StatusSource;
  now?: () => Date;
  repoOf?: (cwd: string) => Promise<string | null>;
  typeLine?: typeof typeLine;
  aheadOf?: typeof aheadOf;
  /** how a branch is found to have moved past a commit (tests answer without git) */
  movedPast?: typeof branchMovedPastAsync;
  /** how a ref's commit is found (tests answer without git) */
  tipOf?: (repo: string, ref: string) => Promise<{ tip: string | null; killed: boolean }>;
  /** runs the worktree scan's git and du (tests count calls or hold one up) */
  worktreeRun?: Runner;
  /** runs `git worktree list` (tests answer with a timeout or a failure without git) */
  worktreeListRun?: typeof runGitAsync;
  /** starts the looks' and the scan's git calls (tests give one that counts what is in flight); default a SpawnGate of SPAWN_CAP */
  spawnGate?: SpawnGate;
  /** starts the slow calls (an ahead look, the scan's du); default a SpawnGate of SLOW_CAP */
  slowGate?: SpawnGate;
  /** how long `git worktree list` may run before the last good list is kept (default 3000; a test on a loaded machine gives it longer) */
  worktreeListMs?: number;
  /** how a started card's merged PR is found; with none, nothing is asked and nothing lands (createBridge passes the real one) */
  checkMerged?: MergedCheck;
  /** what a build learned about the work it saw, handed on after the build (the card keeper: ADR-29); with none, nothing is worked out */
  keeper?: { apply(learned: LearnedCards): void };
  /** where a slow build's line goes (the bridge log); with none, nothing is logged */
  log?: (line: string) => void;
  /** how old a board may be and still be answered at once while a new build runs (STALE_BOARD_MS); default 0: always wait */
  staleMs?: number;
  /** whether the build runs in a worker thread: with none, config.json's `board_worker` (default on); false builds on the main thread */
  worker?: boolean;
  /** how long a build may run before its waiters get the "given up" error (BUILD_LIMIT_MS); tests shorten it */
  buildLimitMs?: number;
  /** runs in each build after the session sources are read and before the stages (a test fails or holds a build here, outside the sources' keeper) */
  beforeStages?: () => Promise<void>;
}
