import { branchMovedPastAsync } from '@once-upon-a-diff/adapters/git';
import type { BoardLooks } from '@once-upon-a-diff/adapters/stores/board-looks';
import { MOVED_AT_ONCE, MOVES_KEEP_MS } from './constants.ts';
import { movedAnswer } from './looks-rules.ts';
import { moveFresh } from './looks-types.ts';
import type { LookEnv } from './looks-types.ts';

export class MoveLooks {
  /** whether a tip moved past a commit, by the pair of shas (immutable, so an answer is never stale); a null (the look failed or timed out) is asked again after BRANCH_CACHE_MS */
  readonly kept = new Map<string, { at: number; moved: boolean | null; asking: boolean }>();

  /** the last answer for a branch's worktree and the commit it was told at, whatever the tip: stands while a new tip's look has no answer yet */
  readonly lastMoved = new Map<string, boolean>();

  /** when each moves pair was last asked about, for pruning the looks file */
  private seen = new Map<string, number>();

  private env: LookEnv;

  constructor(env: LookEnv) {
    this.env = env;
  }

  /**
   * Whether a tip has moved past the commit a story or an author's work was reviewed at (Lookups.movedPast). The look runs in
   * the background (a few at a time, the rest on a later poll), so the board build never waits on git; an answer of true drops
   * the kept snapshot.
   */
  movedPast(
    checkout: string,
    told: string,
    tip: string,
    defaultBranch: string | null,
  ): boolean | null {
    const key = `${told}\0${tip}`;
    const kept = this.kept.get(key);
    const now = Date.now();
    // no answer for this tip yet: what the branch's last tip answered stands, so the card keeps its column
    const last = this.lastMoved.get(told);
    if (kept && kept.moved !== null) {
      this.seen.set(key, now);
      if (last !== kept.moved) {
        this.lastMoved.set(told, kept.moved);
        this.env.saveLooks(); // the file keeps which pair was used last
      }
    }
    if (kept && moveFresh(kept, now)) {
      return movedAnswer(kept.moved, last);
    }
    if ([...this.kept.values()].filter((one) => one.asking).length >= MOVED_AT_ONCE) {
      return movedAnswer(kept?.moved, last);
    }
    this.kept.set(key, { at: now, moved: null, asking: true });
    this.seen.set(key, now);
    // the local default branch first: origin's may lag it (never pushed, not fetched), and a patch measured from there would
    // span unrelated commits of the default branch and read a pure rebase as moved
    const bases = defaultBranch ? [defaultBranch, `origin/${defaultBranch}`] : [];
    this.env.track(
      this.env
        .spawned(this.env.host.options.movedPast, branchMovedPastAsync)(checkout, told, tip, bases)
        .then((moved) => {
          this.kept.set(key, { at: Date.now(), moved, asking: false });
          if (moved !== null) {
            this.lastMoved.set(told, moved);
            this.env.saveLooks();
          }
          if (moved) {
            this.env.host.invalidate(); // an approval's branch moved past it: the card leaves Ready to ship on the next poll
          }
        })
        .catch(() => this.kept.set(key, { at: Date.now(), moved: null, asking: false })),
    );
    return movedAnswer(null, last);
  }

  load(entries: BoardLooks['moves'], now: number): void {
    const newest = new Map<string, number>(); // per told: the seen time of the pair that set lastMoved
    for (const [key, one] of Object.entries(entries)) {
      if (now - one.seen < MOVES_KEEP_MS) {
        this.kept.set(key, { at: one.seen, moved: one.moved, asking: false });
        this.seen.set(key, one.seen);
        const told = key.slice(0, key.lastIndexOf('\0'));
        if (one.seen >= (newest.get(told) ?? -1)) {
          newest.set(told, one.seen);
          this.lastMoved.set(told, one.moved);
        }
      }
    }
  }

  toFile(): BoardLooks['moves'] {
    const out: BoardLooks['moves'] = {};
    for (const [key, one] of this.kept) {
      if (one.moved !== null) {
        out[key] = { moved: one.moved, seen: this.seen.get(key) ?? one.at };
      }
    }
    return out;
  }
}
