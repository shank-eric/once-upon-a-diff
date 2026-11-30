/** The board's timing tooltip: how long the bridge's last build took (its Server-Timing header), the machine's load, and the page's own poll gap and round trip. */

/** What the bridge said of its last build. */
export interface ServerTiming {
  buildMs: number;
  load: number | null;
  /** How old the answer is while a new build runs behind it; null when it is a fresh build. */
  ageMs: number | null;
  /** The build behind a kept board last failed. */
  refreshFailed: boolean;
}

/** What this page measured of its own polls: ms from the end of the previous request to the start of this one, and this request's round trip. */
export interface PollTiming {
  gapMs: number | null;
  tookMs: number | null;
  /** The tab was hidden during the gap, so a long gap is the tab resting, not stalling. */
  hiddenInGap?: boolean;
}

/** A poll's timing plus what is needed to measure the next one. */
export interface PollLog extends PollTiming {
  lastEnd: number | null;
  /** Set while the tab is hidden; a poll start moves it into `hiddenInGap` and clears it. */
  hiddenSince: boolean;
}

export const newPollLog = (): PollLog => ({
  gapMs: null,
  tookMs: null,
  hiddenInGap: false,
  lastEnd: null,
  hiddenSince: false,
});

/** A request starts: the gap runs from the previous request's end, so the previous request's own time is not counted again. */
export function pollStarted(log: PollLog, now: number): void {
  log.gapMs = log.lastEnd === null ? null : now - log.lastEnd;
  log.hiddenInGap = log.hiddenSince;
  log.hiddenSince = false;
}

/** A request answered (or failed): its round trip, and where the next gap starts. */
export function pollEnded(log: PollLog, startedAt: number, now: number): void {
  log.tookMs = now - startedAt;
  log.lastEnd = now;
}

/** Reads `build;dur=120, load;desc="2.31"`; null when there is no build entry (an older bridge). */
export function parseServerTiming(header: string | null): ServerTiming | null {
  const build = header?.match(/build;dur=(\d+(?:\.\d+)?)/);
  if (!build) {
    return null;
  }
  const load = header?.match(/load;desc="?(\d+(?:\.\d+)?)/);
  const age = header?.match(/age;dur=(\d+(?:\.\d+)?)/);
  return {
    buildMs: Number(build[1]),
    load: load ? Number(load[1]) : null,
    ageMs: age ? Number(age[1]) : null,
    refreshFailed: /refresh;desc="?failed/.test(header ?? ''),
  };
}

const seconds = (millis: number) => `${(millis / 1000).toFixed(1)} s`;
const span = (millis: number) => (millis < 1000 ? `${Math.round(millis)} ms` : seconds(millis));

/** The tooltip's text, empty when nothing is known yet. */
export function timingText(server: ServerTiming | null, poll: PollTiming): string {
  const parts = [
    ...(server
      ? [
          `bridge build ${span(server.buildMs)}`,
          ...(server.load === null ? [] : [`load ${server.load.toFixed(2)}`]),
        ]
      : []),
    ...(poll.tookMs === null ? [] : [`request ${span(poll.tookMs)}`]),
    ...(poll.gapMs === null
      ? []
      : [`${seconds(poll.gapMs)} between polls${poll.hiddenInGap ? ' (tab was hidden)' : ''}`]),
  ];
  return parts.join(' · ');
}

/** A board older than this when the tab is looked at again is drawn as stale until a fresh one lands. */
export const STALE_AFTER_MS = 5000;

/** The last answer is old enough that showing it as current would mislead (no answer yet is not stale: the page says Loading). */
export const isOldBoard = (log: PollLog, now: number): boolean =>
  log.lastEnd !== null && now - log.lastEnd > STALE_AFTER_MS;

/** An answer older than this is marked on the page. */
export const OLD_ANSWER_MS = 60_000;

/**
 * The note the summary line carries about the answer's freshness, empty when there is nothing to say: how old the kept board is (over
 * a minute), that its refresh failed, and "updating" once (also while the tab that came back is waiting for its first answer).
 */
export function refreshNote(server: ServerTiming | null, tabBack: boolean): string {
  const old = server !== null && server.ageMs !== null && server.ageMs > OLD_ANSWER_MS;
  const parts = [
    ...(old ? [`updated ${agoText(server.ageMs ?? 0)} ago`] : []),
    ...(server?.refreshFailed ? ['last refresh failed'] : []),
    ...(old || tabBack ? ['updating…'] : []),
  ];
  return parts.join(' · ');
}

function agoText(millis: number): string {
  const minutes = Math.round(millis / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}
