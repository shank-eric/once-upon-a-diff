/**
 * How long the engine keeps files and records, named once (liveness.ts is about how fresh a live signal is, not how long
 * a file stays). Each window keeps its own name where it is used and is built from these: the span says the length, the
 * window says what it times. The docs (docs/state-map.md, README) quote these lengths; the bridge's retention-windows test
 * pins both sides.
 */
export const DAY_MS = 24 * 3600 * 1000;
/** Seven days: listener history, kept GitHub answers, finished agents, the compact archive for finished runs, an approval, unread questions, a backfill. */
export const WEEK_MS = 7 * DAY_MS;
/** Thirty days: the board's view of stories, the moves it remembers, the compact archive for stored cards (never shorter than the board's story window). */
export const MONTH_MS = 30 * DAY_MS;

/** The same spans as day counts, for the windows people pass in days (`--days`, `--archive-days`). */
export const WEEK_DAYS = 7;
export const MONTH_DAYS = 30;

/** A finished run goes to the compact archive this many days after it ended. */
export const RUN_ARCHIVE_DAYS = WEEK_DAYS;
/** A stored card goes to the compact archive this many days after it closed: as long as the board lists its story. */
export const CARD_ARCHIVE_DAYS = MONTH_DAYS;

/** A listener's heartbeat file (`listeners/<consumer>.json`) is removed once its last beat is this old: no live listener beats that rarely. */
export const LISTENER_FILE_WINDOW_MS = WEEK_MS;
/** A consumer's cursor file (`cursors/<consumer>.json`) is removed this long after its last move, once its listener file is gone: a consumer that returns reads the inbox again from its start. */
export const CURSOR_FILE_WINDOW_MS = WEEK_MS;
/** A deploy log (`logs/deploy-*.log`) is removed this long after it was last written. */
export const DEPLOY_LOG_WINDOW_MS = WEEK_MS;
