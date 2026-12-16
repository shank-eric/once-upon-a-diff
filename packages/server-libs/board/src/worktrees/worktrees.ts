/**
 * Every git worktree on this Mac, for the board: what git says about each one, kept by a scanner that runs in the
 * background so the board's poll never waits on git.
 *
 *   discovery   the main checkouts of every repo the board knows of (the seeds the board passes: session folders, the
 *               folders ledger tasks name, checkouts the bridge has seen) plus a look in config.json's checkout_dirs two
 *               levels down for folders with a .git. A repo with no linked worktree is dropped. Every 10 minutes.
 *   each scan   `git worktree list --porcelain` per repo, then per worktree: the last commit's time, commits on no
 *               remote, whether it is in live (the main checkout's HEAD) or main (an ancestor), or superseded (every
 *               commit has a copy there: the same patch)
 *               (a merge check that times out keeps the last answer for the same tip)
 *   slower      clean or dirty (every 5 minutes, or when HEAD moved) and size on disk (every hour, one at a time)
 *
 * Every git call has a timeout and runs with `-c core.fsmonitor=false --no-optional-locks`: a wedged fsmonitor daemon
 * (everfi-frontend's worktrees have had them) or a lock must never hold the board up, and a status that times out keeps
 * its last answer and shows as unknown. Merged and superseded answers are kept per (branch tip, target tips), so they
 * are worked out again only when one moves. The result is saved to <home>/worktrees.json so a restart shows the last
 * answer at once, marked stale until a scan confirms it.
 *
 * `judge` is the one place that decides whether a worktree may be cleaned up; the board and the cleanup endpoint share it.
 */

// The code is in worktree-parse.ts, worktree-facts.ts, worktree-scanner.ts, worktree-verdict.ts and worktree-lookup.ts;
// this file keeps the one import path.
export * from './worktree-parse.ts';
export * from './worktree-stories.ts';
export * from './worktree-story-move.ts';
export * from './worktree-facts.ts';
export * from './worktree-scanner.ts';
export * from './worktree-verdict.ts';
export * from './worktree-lookup.ts';
