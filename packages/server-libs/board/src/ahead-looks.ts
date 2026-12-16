import { aheadOf } from '@once-upon-a-diff/core/features/publishing/pull-request';
import type { BoardLooks } from '@once-upon-a-diff/adapters/stores/board-looks';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { aheadFresh } from './looks-types.ts';
import type { LookEnv } from './looks-types.ts';

type Found = { story: string | null; checkout: string; count?: number };
type Kept = { at: number; count: number | null; diverged?: true };

/** What aheadOf's answer means for a checkout (see the look in `aheadFor`): its count, and whether the branch was rewritten. */
function aheadAnswer(
  answer: number | 'diverged' | null,
  found: { story: string | null; count?: number },
): { count: number | null; diverged: boolean } {
  if (answer !== 'diverged') {
    return { count: answer, diverged: false };
  }
  if (found.story === null) {
    return { count: 0, diverged: false };
  }
  return { count: Math.max(found.count ?? 0, 1), diverged: true };
}

const keepsDiverged = (count: number | null, diverged: boolean, last: Kept | undefined): boolean =>
  diverged || (count === null && !!last?.diverged);

const isNews = (count: number | null, diverged: boolean, last: Kept | undefined): boolean =>
  count !== null && (last?.count !== count || !!last?.diverged !== diverged);

/** commits ahead of origin per checkout and branch, looked up in the background */
export class AheadLooks {
  readonly kept = new Map<string, Kept>();

  private env: LookEnv;

  constructor(env: LookEnv) {
    this.env = env;
  }

  /**
   * A PR card's commits ahead of origin, as the checkout of a local story of its branch has them. The look (git
   * ls-remote) runs in the background, at most every AHEAD_MS, and a change drops the kept snapshot. Null when nothing is
   * ahead.
   */
  aheadFor(found: Found, branch: string): BoardCard['ahead'] {
    const key = `${found.checkout}\0${branch}`;
    const kept = this.kept.get(key);
    const now = Date.now();
    if (!kept || !aheadFresh(kept, now)) {
      // the old answer stays until the new one arrives, and a failed look keeps it
      this.kept.set(key, { ...kept, at: now, count: kept?.count ?? null });
      this.env.track(
        // the ls-remote may hang for its 20 s timeout: it waits on the slow gate, never the one the quick looks share
        this.env.slowGate
          .run(() => (this.env.host.options.aheadOf ?? aheadOf)(found.checkout, branch))
          .then((answer) => this.land(key, found, answer))
          .catch(() => undefined),
      );
    }
    // the look at origin is exact once it has answered (0 included); until then the scanner's count, if the caller has one
    const count = kept?.count ?? found.count;
    if (!count) {
      return null;
    }
    return kept?.diverged
      ? { count, story: found.story, diverged: true }
      : { count, story: found.story };
  }

  /** Keeps what aheadOf answered for a key, and drops the snapshot when it is news. */
  private land(key: string, found: Found, answer: number | 'diverged' | null): void {
    // a diverged branch is an answer too: its commits are ahead of nothing a push can fast-forward. With a local story on
    // it (the one to approve) it counts as at least one, marked rewritten; with none there is no news to push
    const { count, diverged } = aheadAnswer(answer, found);
    const last = this.kept.get(key);
    if (isNews(count, diverged, last)) {
      this.env.host.invalidateSoft();
    }
    this.kept.set(key, {
      at: Date.now(),
      count: count ?? last?.count ?? null,
      ...(keepsDiverged(count, diverged, last) && { diverged: true as const }),
    });
    this.env.saveLooks();
  }

  load(entries: BoardLooks['aheads']): void {
    for (const [key, one] of Object.entries(entries)) {
      this.kept.set(key, one);
    }
  }

  toFile(): BoardLooks['aheads'] {
    const out: BoardLooks['aheads'] = {};
    for (const [key, one] of this.kept) {
      out[key] = one.diverged
        ? { at: one.at, count: one.count, diverged: true }
        : { at: one.at, count: one.count };
    }
    return out;
  }
}
