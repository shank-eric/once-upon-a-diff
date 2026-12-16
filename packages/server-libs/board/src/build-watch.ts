import { BUILD_LIMIT_MS } from './constants.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

/** The error a waiter gets when the build it waits on runs past the limit. */
export class GivenUpError extends Error {}

interface WatchDeps {
  limitMs?: number;
  log?(line: string): void;
}

/** The build in flight and what keeps a hung one from blocking the next: its limit, the builds forgotten and their waiters. */
export class BuildWatch {
  private deps: WatchDeps;

  /** The build in flight, so callers arriving while it runs share it instead of starting another. */
  building: Promise<BoardData> | null = null;

  /** When the build in flight started (the board's clock), so one that hangs past BUILD_LIMIT_MS can be forgotten. */
  buildStartedAt = 0;

  /** Builds forgotten as hung that have not settled yet: their outcome is ignored. No cap on them (a cap could stop every later build); the count is in the log line. */
  private forgotten = new Set<Promise<BoardData>>();

  /** Every build ever forgotten (not pruned on settle), so a failure that lands after it settled is still known to be one to ignore. */
  private abandoned = new WeakSet<Promise<BoardData>>();

  /** Per build: the promise that rejects when the build is given up (its one timer, started with the build, or a forget), and how to reject it. */
  private watches = new WeakMap<
    Promise<BoardData>,
    { givenUp: Promise<never>; release(error: Error): void }
  >();

  /** The last build's failure message, until a build succeeds: the stale answer carries it so the page can say the refresh failed. */
  lastError: string | null = null;

  constructor(deps: WatchDeps) {
    this.deps = deps;
  }

  private limitMs(): number {
    return this.deps.limitMs ?? BUILD_LIMIT_MS;
  }

  /** The one way to wait on a build: it answers, or the build's shared "given up" promise (one timer per build, from its start) rejects every waiter together. */
  limited(running: Promise<BoardData>): Promise<BoardData> {
    const watch = this.watches.get(running);
    return watch ? Promise.race([running, watch.givenUp]) : running;
  }

  /** The clock's view of the limit: a build in flight for BUILD_LIMIT_MS is forgotten, so the next build starts at once. */
  forgetHungBuild(now: Date): Error | null {
    if (!this.building || now.getTime() - this.buildStartedAt < this.limitMs()) {
      return null;
    }
    return this.forget(this.building);
  }

  /** Gives up on a build: its late result is dropped, the failure is logged once (with how many forgotten builds are still pending) and flagged as a failed refresh. Returns the error its waiters get. */
  forget(running: Promise<BoardData>): Error {
    const minutes = Math.round(this.limitMs() / 60000);
    if (this.building === running) {
      this.building = null;
      this.forgotten.add(running);
      this.abandoned.add(running);
      const forget = (): void => {
        this.forgotten.delete(running);
      };
      running.then(forget, forget);
      const pending = this.forgotten.size;
      this.noteFailure(
        new Error(
          `build still running after ${minutes} min, given up${pending > 1 ? ` (${pending} forgotten builds pending)` : ''}`,
        ),
      );
    }
    const error = new GivenUpError(`build still running after ${minutes} min, given up`);
    this.watches.get(running)?.release(error);
    return error;
  }

  /** Starts the build's one timer (unref'd, cleared when the build settles): at start + limit it forgets the build and releases all its waiters at once. */
  watchLimit(running: Promise<BoardData>): void {
    let release: (error: Error) => void = () => undefined;
    const givenUp = new Promise<never>((_resolve, reject) => {
      release = reject;
    });
    givenUp.catch(() => undefined); // a build nobody waits on must not leave an unhandled rejection
    this.watches.set(running, { givenUp, release });
    const timer = setTimeout(() => this.forget(running), this.limitMs());
    timer.unref();
    const clear = (): void => clearTimeout(timer);
    running.then(clear, clear);
  }

  /** A failed build is logged once per distinct message (a poll that retries a broken build does not repeat the line). */
  noteFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== this.lastError) {
      this.deps.log?.(`board build failed, still answering the last board: ${message}`);
    }
    this.lastError = message;
  }

  /** Resolves once the build in flight (if any) is over, whatever it found. */
  async settled(): Promise<void> {
    await this.building?.catch(() => undefined);
  }

  /** Whether a build is in flight. */
  get isBuilding(): boolean {
    return this.building !== null;
  }

  isAbandoned(running: Promise<BoardData>): boolean {
    return this.abandoned.has(running);
  }
}
