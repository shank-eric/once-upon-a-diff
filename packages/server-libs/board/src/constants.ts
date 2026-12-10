import { MONTH_MS } from '@once-upon-a-diff/terms/retention';

/** How long the board keeps its answers and its background looks, and how many looks run at once. */

/** The board's answers are kept this long, so several open pages cost one round of reads. */
export const CACHE_MS = 2000;

/** The most a slow build stretches the wait before the next background rebuild (the wait is the last build's duration, at least CACHE_MS). */
export const MAX_REBUILD_BACKOFF_MS = 30000;
/**
 * What the bridge passes as `staleMs`: a board older than CACHE_MS is answered, up to this age (Infinity: any age), at once while a build runs
 * behind it (stale-while-revalidate), so a poll never waits out a build that takes seconds under load or after a deploy or an idle
 * spell. Whatever its age: only a first-ever build (nothing kept) or a click's invalidation (which clears the last board) waits; a background invalidation serves the last board. A Board with no `staleMs`
 * (the tests' default) always answers with a fresh build.
 */
export const STALE_BOARD_MS = Infinity;
/** A background build still running after this long is forgotten: the next poll starts a new one and the answers say the refresh failed. */
export const BUILD_LIMIT_MS = 5 * 60 * 1000;

export const BRANCH_CACHE_MS = 10000;
/** How often a story's ref is looked at again (git rev-parse): the board is a poll or two behind a moved branch, the story page is not. */
export const TIP_MS = 5000;
/** how many tip looks run at once: a first build asks the rest on later polls */
export const TIPS_AT_ONCE = 6;
/** How often a branch's commits-ahead count is looked at again (git ls-remote each time). */
export const AHEAD_MS = 60000;
/** how many moved-past looks run at once: a first build over many Ready cards asks the rest on later polls */
export const MOVED_AT_ONCE = 4;
/** How long a folder's repo answer stays fresh: the 5 minutes the foundation keeps its own (foundation/src/repos.ts REPO_LOOKUP_TTL_MS), so a later look is a cache hit. */
export const REPO_LOOK_MS = 5 * 60 * 1000;
/** A snapshot waits this long for a session's repo to be looked up, then goes on without it (what was last known, or none). */
export const REPO_WAIT_MS = 500;
/** A kept moved-past pair nobody has asked about for this long is dropped from the looks file (its story is gone). */
export const MOVES_KEEP_MS = MONTH_MS;
/** Looks are written to the file at most this often. */
export const LOOKS_SAVE_MS = 1000;
