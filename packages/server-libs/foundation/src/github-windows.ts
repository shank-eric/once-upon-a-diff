/**
 * Every window the engine keeps GitHub's answers for, or waits between asks, in one table (milliseconds). Each site reads
 * its entry; the board's "unconfirmed" age is derived from the watcher's.
 */
const MINUTE = 60 * 1000;

export const GITHUB_WINDOWS = {
  /** How long the watcher keeps one PR's answer (including "nothing yet") before asking GitHub again. */
  watcherCache: 3 * MINUTE,
  /** The longest wait between two asks about a PR or branch whose asks keep failing. */
  watcherMaxBackoff: 30 * MINUTE,
  /** The least time between two refreshes of the same branch or PR (a burst of pings is one). */
  refreshGap: 2000,
  /** The least time between two refreshes of the lists (your open PRs). */
  listGap: 5000,
  /** How long a base branch's required-reviews rule is kept. */
  mergeRules: 30 * MINUTE,
  /** How long a landed-merge check leaves a card alone after its last ask. */
  landMergedAsk: 10 * MINUTE,
  /** How long the gh user's comments on a PR are cached. */
  draftComments: MINUTE,
  /** How long a failed look-up of the signed-in gh user waits before the next try. */
  loginRetry: MINUTE,
  /** How long a freshness lookup is cached. */
  freshness: MINUTE,
} as const;
