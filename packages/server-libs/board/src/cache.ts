/** BoardCache: the snapshot kept for CACHE_MS, stale-while-revalidate, and the invalidation that drops it. */
import { CACHE_MS, MAX_REBUILD_BACKOFF_MS } from './constants.ts';
import { BuildWatch, GivenUpError } from './build-watch.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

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

  private watch: BuildWatch;

  private cache: { at: number; data: BoardData } | null = null;

  /** Bumped when what a build read is out of date, so a build that started before it does not fill the cache. */
  private generation = 0;

  /** counts the hard changes (a click, a write, a moved tip) after which a build that started before must not fill `cache`; a click also clears `last` */
  private hardGeneration = 0;

  /** the last finished build, kept through a background invalidate (a click's clears it) until a newer build lands: what a poll gets at once while the next build runs (STALE_MS) */
  private last: { at: number; data: BoardData } | null = null;

  /** How long the last finished build ran: a soft-invalidated board is rebuilt in the background no sooner than this after it landed (see `backoffMs`). */
  private lastBuildMs = 0;

  /** True from a hard change (a click, a write, a moved tip) until the next build starts: a later soft look cannot undo it, and while it is set the rebuild does not back off. */
  private hardPending = false;

  constructor(deps: CacheDeps) {
    this.deps = deps;
    this.watch = new BuildWatch(deps);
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
      return { data: stale.data, staleForMs: age, refreshError: this.watch.lastError };
    }
    return this.buildFor(stale, age, now);
  }

  /** Joins or starts the build: a kept answer (`stale`) is returned at once with the build running behind it, otherwise the caller waits for the build. */
  private async buildFor(
    stale: { data: BoardData } | null,
    age: number,
    now: Date,
  ): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    this.watch.forgetHungBuild(now);
    const building = this.watch.building ?? this.startBuild(now);
    const waited = this.watch.limited(building);
    if (stale) {
      // the build runs behind the answer: nobody awaits it, so its failure is logged here (an awaited one reaches its caller)
      waited.catch((error: unknown) => {
        if (!this.watch.isAbandoned(building)) {
          this.watch.noteFailure(error);
        }
      });
      return { data: stale.data, staleForMs: age, refreshError: this.watch.lastError };
    }
    return { data: await waited, staleForMs: 0, refreshError: null };
  }

  /** How long a background rebuild (a look's news, or a board that simply expired) waits after the last build landed: at least CACHE_MS, longer after a slow build (so a 10 s build is not rebuilt every 2 s), capped. */
  private backoffMs(): number {
    return Math.min(Math.max(CACHE_MS, this.lastBuildMs), MAX_REBUILD_BACKOFF_MS);
  }

  /** Whether a poll should serve the kept board without starting a build: no build runs, no hard change waits, and the board landed less than the backoff ago. */
  private isBackingOff(age: number): boolean {
    return !this.watch.building && !this.hardPending && age < this.backoffMs();
  }

  /** Whether a kept board is young enough (under `staleMs`) to be answered while a build runs. */
  private isServable(kept: { at: number } | null, age: number): boolean {
    return kept !== null && age >= 0 && age < this.deps.staleMs();
  }

  /** Starts the one build behind the answers; it fills the kept boards when it lands (unless a change outdated what it read) and notes its failure. */
  private startBuild(now: Date): Promise<BoardData> {
    this.deps.beforeBuild();
    const generation = this.generation;
    const hardGeneration = this.hardGeneration;
    this.watch.buildStartedAt = now.getTime();
    this.hardPending = false;
    const running = this.deps
      .build(now)
      .then(
        (data) => {
          // aged from when the build finished: a 2-minute build is fresh when it lands
          if (this.watch.building !== running) {
            return data; // forgotten as hung: what it read is too old to keep
          }
          const builtAt = this.deps.now().getTime();
          this.watch.lastError = null;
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
        if (this.watch.building === running) {
          this.watch.building = null;
        }
      });
    this.watch.watchLimit(running);
    this.watch.building = running;
    return running;
  }

  /** Resolves once the build in flight (if any) is over, whatever it found. */
  settled(): Promise<void> {
    return this.watch.settled();
  }

  /** Whether a build is in flight. */
  get isBuilding(): boolean {
    return this.watch.isBuilding;
  }

  /**
   * Drops the kept answer and answers with a snapshot built after this call. A build already running started before whatever
   * changed (so its asks to GitHub predate it): it is waited out, and not used.
   */
  async rebuild(): Promise<BoardData> {
    this.invalidate();
    const hung = this.watch.forgetHungBuild(this.deps.now());
    if (hung) {
      throw hung; // the build the refresh would wait for is past its limit: answer with that, not never
    }
    if (this.watch.building) {
      // a build that hangs from here ends the wait at the limit with the error; any other outcome of it is not this call's business
      await this.watch.limited(this.watch.building).catch((error: unknown) => {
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
