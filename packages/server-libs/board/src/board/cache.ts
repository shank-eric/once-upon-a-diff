/** BoardCache: the snapshot kept for CACHE_MS, stale-while-revalidate, and the invalidation that drops it. */
import { CACHE_MS } from './constants.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

/** What the cache needs of the Board: how to build, what to do before a build, the clock and how old a board may be and still be answered at once. */
export interface CacheDeps {
  build(now: Date): Promise<BoardData>;
  beforeBuild(): void;
  now(): Date;
  staleMs(): number;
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

  constructor(deps: CacheDeps) {
    this.deps = deps;
  }

  /** The board, fresh (within the 2 s window or a new build): what every action reads, never a stale answer. */
  async snapshot(): Promise<BoardData> {
    return (await this.answer(false)).data;
  }

  /**
   * The board page's poll: like snapshot(), but a board under `staleMs` old is answered at once while a new build runs behind it.
   * `staleForMs` is how old that answer is, 0 when it is not a stale one.
   */
  async poll(): Promise<{ data: BoardData; staleForMs: number }> {
    return this.answer(true);
  }

  private async answer(allowStale: boolean): Promise<{ data: BoardData; staleForMs: number }> {
    const now = this.deps.now();
    const kept = this.cache ?? this.last;
    const age = kept ? now.getTime() - kept.at : -1;
    if (this.cache && age >= 0 && age < CACHE_MS) {
      return { data: this.cache.data, staleForMs: 0 };
    }
    const stale = allowStale && kept && age >= 0 && age < this.deps.staleMs() ? kept : null;
    if (!this.building) {
      this.deps.beforeBuild();
      const generation = this.generation;
      const hardGeneration = this.hardGeneration;
      const running = this.deps
        .build(now)
        .then((data) => {
          if (generation === this.generation) {
            this.cache = { at: now.getTime(), data };
          }
          if (hardGeneration === this.hardGeneration) {
            this.last = { at: now.getTime(), data };
          }
          return data;
        })
        .finally(() => {
          if (this.building === running) {
            this.building = null;
          }
        });
      this.building = running;
    }
    if (stale) {
      // the build runs behind the answer; its own failure is not the poll's
      this.building?.catch(() => undefined);
      return { data: stale.data, staleForMs: age };
    }
    return { data: await this.building, staleForMs: 0 };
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
