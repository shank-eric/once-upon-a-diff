import type { BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import { announceChange } from '../change-signal.ts';
import { waits } from './ctl.ts';
import { runVoiceLog } from './log-fetch.ts';
import { STATUS_FRESH_MS, STATUS_RETRY_MS, generation } from './status.ts';

/** How many lines the voice panel keeps (it scrolls). */
const VOICE_LINES = 20;
/** The first fetch asks for the newest lines up to this many, and later ones only for the last few minutes. */
const LOG_FIRST_LIMIT = 60;
const LOG_WINDOW_S = 5 * 60;
/** The most lines a session's log keeps between fetches. */
const LOG_KEEP = 200;

/** One session's lines kept between builds: by key, so a line that comes again (its status changed) replaces itself. */
interface KeptLog {
  entries: Map<string, BoardVoiceLine>;
  lines: BoardVoiceLine[];
  /** when the last call ended, epoch ms */
  at: number;
  failed: boolean;
  /** the newest line's time, epoch s, as of the last good call (0 for none) */
  newest: number;
  /** the last good call ran with voice off: nothing new can come, so no more calls until voice is on again */
  settled: boolean;
}
const logKept = new Map<string, KeptLog>();
const logRunning = new Map<string, Promise<void>>();
/** The sessions whose refresh a build is waiting on right now: it takes the lines itself, so the board need not be told. */
const logAwaited = new Set<string>();
/** The session each Larmor folder's board builds last asked for: the pinned one (the panel's poll may only ask for it). */
const pinned = new Map<string, string>();

/** The time of the newest entry (they are sorted oldest first), epoch seconds; 0 for none. */
const lastAtSeconds = (sorted: [string, BoardVoiceLine][]): number =>
  sorted.length ? sorted[sorted.length - 1][1].at / 1000 : 0;

const sameLines = (first: BoardVoiceLine[], second: BoardVoiceLine[]): boolean =>
  JSON.stringify(first) === JSON.stringify(second);

/** One voice session is pinned at a time: drops the lines of a session that came before. */
function forgetOtherSessions(larmorDir: string, key: string): void {
  for (const other of [...logKept.keys()]) {
    if (other.startsWith(`${larmorDir}\n`) && other !== key) {
      logKept.delete(other);
    }
  }
}

/** Merges a finished call's lines into what is kept for the session, and tells the board when that changed what it shows. */
function keepLanded(
  landing: { larmorDir: string; key: string; kept: KeptLog | undefined; live: boolean },
  got: { key: string; line: BoardVoiceLine }[],
  failed: boolean,
): void {
  const { larmorDir, key, kept, live } = landing;
  const entries = new Map(kept?.entries);
  for (const { key: lineKey, line } of got) {
    entries.set(lineKey, line);
  }
  const newest = [...entries.entries()].sort((first, second) => first[1].at - second[1].at);
  const keptEntries = new Map(newest.slice(-LOG_KEEP));
  forgetOtherSessions(larmorDir, key);
  const lines = [...keptEntries.values()].slice(-VOICE_LINES);
  logKept.set(key, {
    entries: keptEntries,
    lines,
    at: Date.now(),
    failed,
    newest: failed ? (kept?.newest ?? 0) : lastAtSeconds(newest),
    settled: !failed && !live,
  });
  // new lines, and no build waiting for this call (voiceLines): the next poll must show them
  if (kept && !logAwaited.has(key) && !sameLines(kept.lines, lines)) {
    announceChange();
  }
}

function refreshLog(larmorDir: string, session: string, live: boolean): Promise<void> {
  const key = `${larmorDir}\n${session}`;
  const running = logRunning.get(key);
  if (running) {
    return running;
  }
  const started = generation();
  const kept = logKept.get(key);
  // The first call takes the newest lines. Later ones re-read from five minutes before the newest line the last good call
  // saw (and no later than five minutes ago), so the window always overlaps what is already kept even after a long gap
  // with no polls or failing calls: a spoken line keeps the time it was queued while its status changes, so asking only
  // after the last time seen would miss those changes.
  const since = kept?.entries.size
    ? Math.min(kept.newest - LOG_WINDOW_S, Date.now() / 1000 - LOG_WINDOW_S)
    : undefined;
  const call: Promise<void> = runVoiceLog(
    larmorDir,
    session,
    since === undefined ? LOG_FIRST_LIMIT : LOG_KEEP,
    since,
  )
    .then((got) => ({ got, failed: false }))
    .catch(() => ({ got: [], failed: true }))
    .then(({ got, failed }) => {
      // the call's own entry always goes, so the next poll can make a new call; a stale call only loses its lines
      if (logRunning.get(key) === call) {
        logRunning.delete(key);
      }
      if (started === generation()) {
        keepLanded({ larmorDir, key, kept, live }, got, failed);
      }
    });
  logRunning.set(key, call);
  return call;
}

/**
 * With voice on, lines gone stale are refreshed before the build answers, for up to waits.freshWaitMs (a `voice_ctl log` takes
 * 70 to 90 ms), so a line just spoken shows on this poll, not the next. Slower than that, the build goes on with the kept
 * lines and the call, when it lands with news, tells the board (announceChange).
 */
async function freshLines(
  larmorDir: string,
  session: string,
  key: string,
  keptLines: BoardVoiceLine[],
): Promise<BoardVoiceLine[]> {
  logAwaited.add(key);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      refreshLog(larmorDir, session, true),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waits.freshWaitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    logAwaited.delete(key);
  }
  return logKept.get(key)?.lines ?? keptLines;
}

/**
 * The voice session's last few lines, oldest first, from `voice_ctl log` (what it said, and what you said since it first
 * spoke). Like the status, a build does not wait for it once there are lines: it gets the last ones, and one refresh runs in
 * the background when they are over a poll old (after a failure, 10 s). With no lines yet a build waits a second at most
 * (the cold wait, as for voiceState). Never rejects; [] when voice_ctl cannot say.
 */
export function voiceLines(
  larmorDir: string,
  session: string,
  live: boolean,
): Promise<BoardVoiceLine[]> {
  const key = `${larmorDir}\n${session}`;
  pinned.set(larmorDir, session);
  const kept = logKept.get(key);
  if (kept) {
    // with voice off and the lines fetched once since it ended, nothing new can come: no more calls until voice is on again
    const idle = kept.settled && !live;
    if (!idle && Date.now() - kept.at >= (kept.failed ? STATUS_RETRY_MS : STATUS_FRESH_MS)) {
      if (live && !kept.failed) {
        return freshLines(larmorDir, session, key, kept.lines);
      }
      void refreshLog(larmorDir, session, live);
      return Promise.resolve(kept.lines);
    }
    return Promise.resolve(kept.lines);
  }
  const call = refreshLog(larmorDir, session, live);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), waits.coldWaitMs);
    void call.then(() => {
      clearTimeout(timer);
      resolve(logKept.get(key)?.lines ?? []);
    });
  });
}

/**
 * The session's lines as of now, for the panel's own short poll: a `voice_ctl log` call (coalesced with one already running)
 * that the board is not told of, since the answer goes to the caller. A line just queued is there at once, with its status.
 * Null for a session that is not the pinned one (a panel still on the old session): its call would evict the pinned
 * session's kept lines. After a failure it waits out the back-off, as a build does; a forget while the call runs keeps what
 * the caller's last answer had.
 */
export async function voiceLinesNow(
  larmorDir: string,
  session: string,
): Promise<BoardVoiceLine[] | null> {
  const pin = pinned.get(larmorDir);
  if (pin !== undefined && pin !== session) {
    return null;
  }
  const key = `${larmorDir}\n${session}`;
  const before = logKept.get(key);
  if (before?.failed && Date.now() - before.at < STATUS_RETRY_MS) {
    return before.lines;
  }
  logAwaited.add(key);
  try {
    await refreshLog(larmorDir, session, true);
  } finally {
    logAwaited.delete(key);
  }
  return logKept.get(key)?.lines ?? before?.lines ?? [];
}

/** Forget the kept lines and any log call already running. */
export function forgetLog(): void {
  logKept.clear();
  logRunning.clear();
  pinned.clear();
}
