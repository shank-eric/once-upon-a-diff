/**
 * How long the engine keeps files and records, named once (liveness.ts is about how fresh a live signal is, not how long
 * a file stays). Each window keeps its own name where it is used and is built from these: the span says the length, the
 * window says what it times. The docs (docs/state-map.md, README) quote these lengths; the bridge's retention-windows test
 * pins both sides.
 */
export const DAY_MS = 24 * 3600 * 1000;
/** Seven days: listener history, kept GitHub answers, finished agents, an approval, unread questions, a backfill. */
export const WEEK_MS = 7 * DAY_MS;
/** Thirty days: the board's view of stories, the moves it remembers, the compact archive. */
export const MONTH_MS = 30 * DAY_MS;

/** The same spans as day counts, for the windows people pass in days (`--days`, `--archive-days`). */
export const WEEK_DAYS = 7;
export const MONTH_DAYS = 30;
