/** BoardCache: the snapshot kept for CACHE_MS, stale-while-revalidate, and the invalidation that drops it. */
import { CACHE_MS } from './constants.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

/** What the cache needs of the Board: how to build, what to do before a build, the clock and how old a board may be and still be answered at once. */
export interface CacheDeps {
  build(now: Date): Promise<BoardData>;
  beforeBuild(): void;
  now(): Date;
  staleMs(): number;
  /** where a background build's failure is written (one line) */
  log?(line: string): void;
}

/** The kept board: the last answer, the build in flight that callers share, and the counters that keep an outdated build from refilling it. */
export class BoardCache {
  private deps: CacheDeps;

  private cache: { at: number; data: BoardData } | null = null;

  /** The build in flight, so callers arriving while it runs share it instead of starting another. */
  private building: Promise<BoardData> | null = null;

  /** Bumped when what a build read is out of date, so a build that started before it does not fill the cache. */
  private generation = 0;

  /** counts the changes (a click, a write) after which an older board must not be shown, even for the moment a build takes */
  private hardGeneration = 0;

  /** the last finished build that no click or write has outdated: what a poll gets at once while the next build runs (STALE_MS) */
  private last: { at: number; data: BoardData } | null = null;

  /** The last build's failure message, until a build succeeds: the stale answer carries it so the page can say the refresh failed. */
  private lastError: string | null = null;

  constructor(deps: CacheDeps) {
    this.deps = deps;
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
    const stale = allowStale && kept && age >= 0 && age < this.deps.staleMs() ? kept : null;
    const building = this.building ?? this.startBuild(now);
    if (stale) {
      // the build runs behind the answer: nobody awaits it, so its failure is logged here (an awaited one reaches its caller)
      building.catch((error: unknown) => this.noteFailure(error));
      return { data: stale.data, staleForMs: age, refreshError: this.lastError };
    }
    return { data: await building, staleForMs: 0, refreshError: null };
  }

  /** Starts the one build behind the answers; it fills the kept boards when it lands (unless a change outdated what it read) and notes its failure. */
  private startBuild(now: Date): Promise<BoardData> {
    this.deps.beforeBuild();
    const generation = this.generation;
    const hardGeneration = this.hardGeneration;
    const running = this.deps
      .build(now)
      .then(
        (data) => {
          // aged from when the build finished: a 2-minute build is fresh when it lands
          const builtAt = this.deps.now().getTime();
          this.lastError = null;
          if (generation === this.generation) {
            this.cache = { at: builtAt, data };
          }
          if (hardGeneration === this.hardGeneration) {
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
    this.building = running;
    return running;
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
    await this.building?.catch(() => undefined);
    return this.snapshot();
  }

  /** Drop the kept answer, and keep a build already running from refilling it with what it read before the change. The last board is no longer served while a build runs: what changed must show. */
  invalidate(): void {
    this.invalidateSoft();
    this.hardGeneration += 1;
    this.last = null;
  }

  /** A background look found something new: the next poll builds again, but the last board may still be served at once while it does (a look is not a click). */
  invalidateSoft(): void {
    this.generation += 1;
    this.cache = null;
  }
}
