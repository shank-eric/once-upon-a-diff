/** BoardCache: the snapshot kept for CACHE_MS, stale-while-revalidate, and the invalidation that drops it. */
import { BUILD_LIMIT_MS, CACHE_MS, MAX_REBUILD_BACKOFF_MS } from './constants.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

/** The error a waiter gets when the build it waits on runs past the limit. */
class GivenUpError extends Error {}

/** What the cache needs of the Board: how to build, what to do before a build, the clock and how old a board may be and still be answered at once. */
export interface CacheDeps {
  build(now: Date): Promise<BoardData>;
  beforeBuild(): void;
  now(): Date;
  staleMs(): number;
  /** how long a build may run before it is given up on (BUILD_LIMIT_MS) */
  limitMs?: number;
  /** where a background build's failure is written (one line) */
  log?(line: string): void;
}

/** The kept board: the last answer, the build in flight that callers share, and the counters that keep an outdated build from refilling it. */
export class BoardCache {
  private deps: CacheDeps;

  private cache: { at: number; data: BoardData } | null = null;

  /** The build in flight, so callers arriving while it runs share it instead of starting another. */
  private building: Promise<BoardData> | null = null;

  /** When the build in flight started (the board's clock), so one that hangs past BUILD_LIMIT_MS can be forgotten. */
  private buildStartedAt = 0;

  /** Builds forgotten as hung that have not settled yet: their outcome is ignored. No cap on them (a cap could stop every later build); the count is in the log line. */
  private forgotten = new Set<Promise<BoardData>>();

  /** Every build ever forgotten (not pruned on settle), so a failure that lands after it settled is still known to be one to ignore. */
  private abandoned = new WeakSet<Promise<BoardData>>();

  /** Per build: the promise that rejects when the build is given up (its one timer, started with the build, or a forget), and how to reject it. */
  private watches = new WeakMap<
    Promise<BoardData>,
    { givenUp: Promise<never>; release(error: Error): void }
  >();

  /** Bumped when what a build read is out of date, so a build that started before it does not fill the cache. */
  private generation = 0;

  /** counts the hard changes (a click, a write, a moved tip) after which a build that started before must not fill `cache`; a click also clears `last` */
  private hardGeneration = 0;

  /** the last finished build, kept through a background invalidate (a click's clears it) until a newer build lands: what a poll gets at once while the next build runs (STALE_MS) */
  private last: { at: number; data: BoardData } | null = null;

  /** The last build's failure message, until a build succeeds: the stale answer carries it so the page can say the refresh failed. */
  private lastError: string | null = null;

  /** How long the last finished build ran: a soft-invalidated board is rebuilt in the background no sooner than this after it landed (see `backoffMs`). */
  private lastBuildMs = 0;

  /** True from a hard change (a click, a write, a moved tip) until the next build starts: a later soft look cannot undo it, and while it is set the rebuild does not back off. */
  private hardPending = false;

  constructor(deps: CacheDeps) {
    this.deps = deps;
  }

  /** The board this cache last built (kept even when stale), or null before the first build: no build is started to answer. */
  built(): BoardData | null {
    return (this.cache ?? this.last)?.data ?? null;
  }

  /** The board, fresh (within the 2 s window or a new build): what every action reads, never a stale answer. */
  async snapshot(): Promise<BoardData> {
    return (await this.answer(false)).data;
  }

  /**
   * The board page's poll: like snapshot(), but a board under `staleMs` old is answered at once while a new build runs behind it.
   * `staleForMs` is how old that answer is (counted from when its build finished), 0 when it is not a stale one; `refreshError` is why the
   * build behind it last failed, null when it did not.
   */
  async poll(): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    return this.answer(true);
  }

  private async answer(
    allowStale: boolean,
  ): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    const now = this.deps.now();
    const kept = this.cache ?? this.last;
    const age = kept ? now.getTime() - kept.at : -1;
    if (this.cache && age >= 0 && age < CACHE_MS) {
      return { data: this.cache.data, staleForMs: 0, refreshError: null };
    }
    const stale = allowStale && this.isServable(kept, age) ? kept : null;
    if (stale && this.isBackingOff(age)) {
      return { data: stale.data, staleForMs: age, refreshError: this.lastError };
    }
    return this.buildFor(stale, age, now);
  }

  /** Joins or starts the build: a kept answer (`stale`) is returned at once with the build running behind it, otherwise the caller waits for the build. */
  private async buildFor(
    stale: { data: BoardData } | null,
    age: number,
    now: Date,
  ): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    this.forgetHungBuild(now);
    const building = this.building ?? this.startBuild(now);
    const waited = this.limited(building);
    if (stale) {
      // the build runs behind the answer: nobody awaits it, so its failure is logged here (an awaited one reaches its caller)
      waited.catch((error: unknown) => {
        if (!this.abandoned.has(building)) {
          this.noteFailure(error);
        }
      });
      return { data: stale.data, staleForMs: age, refreshError: this.lastError };
    }
    return { data: await waited, staleForMs: 0, refreshError: null };
  }

  /** How long a background rebuild (a look's news, or a board that simply expired) waits after the last build landed: at least CACHE_MS, longer after a slow build (so a 10 s build is not rebuilt every 2 s), capped. */
  private backoffMs(): number {
    return Math.min(Math.max(CACHE_MS, this.lastBuildMs), MAX_REBUILD_BACKOFF_MS);
  }

  /** Whether a poll should serve the kept board without starting a build: no build runs, no hard change waits, and the board landed less than the backoff ago. */
  private isBackingOff(age: number): boolean {
    return !this.building && !this.hardPending && age < this.backoffMs();
  }

  /** The one way to wait on a build: it answers, or the build's shared "given up" promise (one timer per build, from its start) rejects every waiter together. */
  private limited(running: Promise<BoardData>): Promise<BoardData> {
    const watch = this.watches.get(running);
    return watch ? Promise.race([running, watch.givenUp]) : running;
  }

  /** Whether a kept board is young enough (under `staleMs`) to be answered while a build runs. */
  private isServable(kept: { at: number } | null, age: number): boolean {
    return kept !== null && age >= 0 && age < this.deps.staleMs();
  }

  /** The clock's view of the limit: a build in flight for BUILD_LIMIT_MS is forgotten, so the next build starts at once. */
  private forgetHungBuild(now: Date): Error | null {
    if (
      !this.building ||
      now.getTime() - this.buildStartedAt < (this.deps.limitMs ?? BUILD_LIMIT_MS)
    ) {
      return null;
    }
    return this.forget(this.building);
  }

  /** Gives up on a build: its late result is dropped, the failure is logged once (with how many forgotten builds are still pending) and flagged as a failed refresh. Returns the error its waiters get. */
  private forget(running: Promise<BoardData>): Error {
    const minutes = Math.round((this.deps.limitMs ?? BUILD_LIMIT_MS) / 60000);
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

  /** Starts the one build behind the answers; it fills the kept boards when it lands (unless a change outdated what it read) and notes its failure. */
  private startBuild(now: Date): Promise<BoardData> {
    this.deps.beforeBuild();
    const generation = this.generation;
    const hardGeneration = this.hardGeneration;
    this.buildStartedAt = now.getTime();
    this.hardPending = false;
    const running = this.deps
      .build(now)
      .then(
        (data) => {
          // aged from when the build finished: a 2-minute build is fresh when it lands
          if (this.building !== running) {
            return data; // forgotten as hung: what it read is too old to keep
          }
          const builtAt = this.deps.now().getTime();
          this.lastError = null;
          this.lastBuildMs = Math.max(0, builtAt - now.getTime());
          if (generation === this.generation) {
            this.cache = { at: builtAt, data };
          }
          // a build outdated by a hard invalidate is still newer than `last` (served stale, never as `cache`), so repeated invalidates cannot freeze the board
          if (hardGeneration === this.hardGeneration || !this.last || builtAt >= this.last.at) {
            this.last = { at: builtAt, data };
          }
          return data;
        },
        (error: unknown) => {
          throw error;
        },
      )
      .finally(() => {
        if (this.building === running) {
          this.building = null;
        }
      });
    this.watchLimit(running);
    this.building = running;
    return running;
  }

  /** Starts the build's one timer (unref'd, cleared when the build settles): at start + limit it forgets the build and releases all its waiters at once. */
  private watchLimit(running: Promise<BoardData>): void {
    let release: (error: Error) => void = () => undefined;
    const givenUp = new Promise<never>((_resolve, reject) => {
      release = reject;
    });
    givenUp.catch(() => undefined); // a build nobody waits on must not leave an unhandled rejection
    this.watches.set(running, { givenUp, release });
    const timer = setTimeout(() => this.forget(running), this.deps.limitMs ?? BUILD_LIMIT_MS);
    timer.unref();
    const clear = (): void => clearTimeout(timer);
    running.then(clear, clear);
  }

  /** A failed build is logged once per distinct message (a poll that retries a broken build does not repeat the line). */
  private noteFailure(error: unknown): void {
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

  /**
   * Drops the kept answer and answers with a snapshot built after this call. A build already running started before whatever
   * changed (so its asks to GitHub predate it): it is waited out, and not used.
   */
  async rebuild(): Promise<BoardData> {
    this.invalidate();
    const hung = this.forgetHungBuild(this.deps.now());
    if (hung) {
      throw hung; // the build the refresh would wait for is past its limit: answer with that, not never
    }
    if (this.building) {
      // a build that hangs from here ends the wait at the limit with the error; any other outcome of it is not this call's business
      await this.limited(this.building).catch((error: unknown) => {
        if (error instanceof GivenUpError) {
          throw error;
        }
      });
    }
    return this.snapshot();
  }

  /** A click's change: drop the kept answer and the last board too, so the page's next poll waits for the build that shows what it did. A build already running does not refill them with what it read before the change. */
  invalidate(): void {
    this.invalidateBackground();
    this.last = null;
  }

  /** A change nobody is waiting on (a moved tip, a review write, a landing): the last board stays for polls (stale, with its age) until the one rebuild lands; rebuild() still waits for the fresh build. */
  invalidateBackground(): void {
    this.invalidateSoft();
    this.hardPending = true;
    this.hardGeneration += 1;
  }

  /** A background look found something new: the next poll builds again, but the last board may still be served at once while it does (a look is not a click). */
  invalidateSoft(): void {
    this.generation += 1;
    this.cache = null;
  }
}
