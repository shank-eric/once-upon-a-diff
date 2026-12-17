/* Every wait limit but usage's is above its stale limit. */

/** How one lock judges and waits (milliseconds). */
export interface LockRule {
  /** a lock folder untouched for this long is a crashed holder's and is taken over */
  staleMs: number;
  /** how long a waiter waits for a holder before it gives up (Infinity: never) */
  waitMs: number;
  /** a lock file or filled folder from an earlier version this old is cleared away */
  leftoverMs: number;
  /** whether a filled folder at the path is a leftover too (false: only a file or link is; a folder is a live holder's) */
  clearsFolders: boolean;
}

export const LOCK_RULES: Record<'store' | 'usage' | 'heavy', LockRule> = {
  /** builds.json, fixes.json, backlog.jsonl...: waits past stale, then throws ELOCKBUSY. */
  store: { staleMs: 30_000, waitMs: 35_000, leftoverMs: 2_000, clearsFolders: true },
  // The one exception: waitMs is BELOW staleMs. Usage is dev instrumentation and must never block a tool, so a waiter gives up
  // after 1.5 s and runs its work unlocked, even though a crashed holder's lock is not yet takeable.
  usage: { staleMs: 5_000, waitMs: 1_500, leftoverMs: 5_000, clearsFolders: true },
  /** the machine-wide heavy lock: a run waits in a queue for as long as it takes. staleMs is the default (an env overrides it). */
  heavy: { staleMs: 60_000, waitMs: Infinity, leftoverMs: 2_000, clearsFolders: false },
};
