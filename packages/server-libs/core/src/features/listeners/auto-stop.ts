/*
 * A story listener's natural end. A page showing a story tells the bridge so: the panel's pulse (every 5s while
 * its tab shows) and the local page's version poll (while its panel is closed). The bridge notes the time as the
 * story's seen.json, at most every SEEN_WRITE_MS. A `wait --story` has no idle window: an idle wait costs nothing, so
 * it keeps waiting while the story is in review, whether or not a page shows it, and stops once it is not: the story is
 * gone (deleted), or an approval that counts is on it (a wait started on an approved story, as after handling an
 * approval, ends at once). An approval, a fix request and a question made while it waits end it by being handed over.
 * A `wait --repo` stops once no page has shown any of the repo's stories for the idle window
 * (listen_idle_minutes, default 10), and also when the board's Stop listening asks (a stop request: stopRequest). Both
 * are logged to <home>/listeners.log, as is a story wait's stop. Catch-all waits never stop this way. Every wait that has a Claude
 * session also stops, logged the same way, once that session's process is gone or the session has sat idle for
 * SESSION_IDLE_MS (an hour, the prompt-cache window) by its registry entry (wait.ts), --keep or not.
 *
 * A tab in the background doesn't pulse, but its page is still open: while the tab is hidden the panel and the local
 * page send a slow "still open" signal instead (POST /api/stories/<id>/seen, about once a minute, STILL_OPEN_MS in
 * panel/src/shell/overlay/index.ts and web/public/local/polls.ts). It does nothing but note the story as seen, so a reader who keeps the
 * story's tab in the background doesn't lose the repo listener. Only a closed tab, or a browser that stops its timers,
 * lets the idle window run out.
 */
import { repoKey } from '@once-upon-a-diff/terms/ids';
import { isFixClaimed, readFixes } from '@once-upon-a-diff/state/queues/requests/fixes';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { readJson, writeFileAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { plural } from '@once-upon-a-diff/terms/text';
import path from 'node:path';
import {
  processRunning,
  ownProcess,
  sessionStatus,
} from '@once-upon-a-diff/adapters/claude-sessions/registry-process';
import { SEEN_WRITE_MS } from '@once-upon-a-diff/terms/timing';
import { approvalAtTip, type TipReader } from '@once-upon-a-diff/stories/story-state';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { ensureDir, appendText } from '@once-upon-a-diff/adapters/stores/fs/files';

const SEEN_FILE = 'seen.json';
const DEFAULT_IDLE_MINUTES = 10;

/** When each story's seen.json was last written by this bridge, so a pulse every 5s writes it twice a minute. */
const lastWritten = new Map<string, number>();

/** A page shows this story now. `minGap` is how soon after the last write another is made (a hidden tab's rare signal asks for 0). */
export function noteSeen(
  stories: StoryStore,
  id: string,
  now = Date.now(),
  minGap = SEEN_WRITE_MS,
): void {
  if (now - (lastWritten.get(id) || 0) < minGap) {
    return;
  }
  lastWritten.set(id, now);
  try {
    stories.writeState(id, SEEN_FILE, { at: new Date(now).toISOString() });
  } catch {
    /* not worth failing a pulse over */
  }
}

/** When a page last showed the story, in ms, or null when none has. */
function lastSeen(stories: StoryStore, id: string): number | null {
  const seen = stories.readState<{ at?: string } | null>(id, SEEN_FILE, null);
  const seenAt = seen && seen.at ? Date.parse(seen.at) : NaN;
  return Number.isFinite(seenAt) ? seenAt : null;
}

/** What this listener still has in hand for the story (a fix request or a rebuild it claimed), or null. */
export function inHand(home: string, consumer: string, story: string): string | null {
  const fixes = Object.values(readFixes(home)).filter(
    (request) =>
      request.story === story && request.claimed_by === consumer && isFixClaimed(request),
  );
  if (fixes.length) {
    return plural(fixes.length, 'fix request');
  }
  const rebuilding = new Builds(home)
    .pending()
    .some((build) => build.story === story && build.claimed_by === consumer);
  return rebuilding ? 'a rebuild' : null;
}

/** How long the session that started a wait may sit idle before the wait stops: the prompt-cache window. */
export const SESSION_IDLE_MS = 60 * 60000;

/** The window in words: minutes, or seconds for one under a minute (tests use short ones). */
const windowText = (windowMs: number) => {
  if (windowMs === SESSION_IDLE_MS) {
    return 'an hour';
  }
  return windowMs >= 60000
    ? plural(Math.round(windowMs / 60000), 'minute')
    : plural(Math.round(windowMs / 1000), 'second');
};

/**
 * Why the story's listener should stop now, or null: the story is no longer in review (it is gone, or an approval that
 * still counts is on it), never that no page shows it.
 */
export function stopReason({
  stories,
  story,
  tipReader,
}: {
  stories: StoryStore;
  story: string;
  tipReader?: TipReader;
}): string | null {
  const dir = stories.dirOf(story);
  if (!dir) {
    return 'the story is no longer there';
  }
  return approvalAtTip(stories, story, readMeta(dir), Date.now(), tipReader)
    ? 'the story is approved'
    : null;
}

/** The idle window for a repo's wait: listen_idle_minutes in config.json, else DEFAULT_IDLE_MINUTES. */
export const repoIdleMsOf = (home: string): number =>
  (readSettings(home).repoListenerIdleMinutes ?? DEFAULT_IDLE_MINUTES) * 60000;

/** What this listener still has in hand in the repo (a fix request or a build it claimed), or null. */
function repoInHand(
  home: string,
  consumer: string,
  stories: StoryStore,
  repo: string,
): string | null {
  const storiesOfRepo = new Set(
    stories
      .list()
      .filter((story) => story.repo && sameRepo(story.repo, repo))
      .map((story) => story.id),
  );
  const fixes = Object.values(readFixes(home)).filter(
    (request) =>
      request.claimed_by === consumer &&
      request.status === 'pending' &&
      (storiesOfRepo.has(request.story) || (request.repo && sameRepo(request.repo, repo))),
  );
  if (fixes.length) {
    return plural(fixes.length, 'fix request');
  }
  const building = new Builds(home)
    .pending()
    .some((build) => build.claimed_by === consumer && build.repo && sameRepo(build.repo, repo));
  return building ? 'a build' : null;
}

/**
 * Why a repo's listener should stop now, or null: no page has shown any of the repo's stories for the idle window (counted
 * from when the wait started, if none has since), unless it has a fix request or a build of the repo in hand.
 */
export function repoStopReason({
  home,
  stories,
  repo,
  consumer,
  startedAt,
  idleMs,
  now = Date.now(),
}: {
  home: string;
  stories: StoryStore;
  repo: string;
  consumer: string;
  startedAt: number;
  idleMs: number;
  now?: number;
}): string | null {
  const seen = stories
    .list()
    .filter((story) => story.repo && sameRepo(story.repo, repo))
    .map((story) => lastSeen(stories, story.id) || 0);
  const since = Math.max(startedAt, ...seen);
  if (now - since < idleMs || repoInHand(home, consumer, stories, repo)) {
    return null;
  }
  return `no page has shown one of its stories for ${windowText(idleMs)}`;
}

const STOPS = 'listener-stops.json';

/** The file the board's Stop listening writes (a wait looks at its stamp to know a stop may be asked). */
export const stopsFile = (home: string) => path.join(home, STOPS);

/** The board's Stop listening: every `wait --repo` for the repo that started before now ends on its next look (within ≈2 s). */
export function requestStop(home: string, repo: string, now = Date.now()): void {
  ensureDir(home);
  const file = path.join(home, STOPS);
  const stops = readJson<Record<string, number>>(file, {}) ?? {};
  writeFileAtomic(file, JSON.stringify({ ...stops, [repoKey(repo)]: now }, null, 2) + '\n', 0o600);
}

/** Whether a stop was asked for the repo after this wait started. */
export function stopRequested(home: string, repo: string, startedAt: number): string | null {
  const stops = readJson<Record<string, number>>(path.join(home, STOPS));
  if (stops == null) {
    return null; // no file, not JSON or null: no stop was asked for, whatever the start time
  }
  return (stops[repoKey(repo)] ?? 0) >= startedAt ? 'stopped from the board' : null;
}

/** Why a wait stops once the Claude process that started it is gone. */
export const SESSION_ENDED = 'its Claude session ended';

/** A registry status that is the session waiting for its next prompt: "shell" is idle with a background shell (the wait itself) running. */
const isIdleStatus = (status: string) => status === 'idle' || status === 'shell';

/**
 * Why this wait's Claude session is over (and its id), or null; null too when there is nothing to watch. The session's process is found once, now: the first ancestor of
 * `fromPid` with a registry entry (a registry session id can name several processes, and Claude Code rewrites it on
 * /clear and /resume). From then on only that pid is asked, never through sessionLive's cache. Gone, or idle (status "idle"
 * or "shell" for idleMs by statusUpdatedAt), holds over two looks in a row, so one bad read can't end a live wait. No
 * session, no registry ancestor, a torn read or another status ("busy", "waiting"): never a reason.
 */
export function sessionWatch(
  home: string,
  session: string | null | undefined,
  { idleMs = SESSION_IDLE_MS, fromPid = process.ppid }: { idleMs?: number; fromPid?: number } = {},
): (() => { reason: string; session: string } | null) | null {
  const dir = readSettings(home).board.sessionsDir;
  const proc = session ? ownProcess(dir, fromPid) : null;
  if (!session || !proc) {
    return null;
  }
  let last: string | null = null;
  const look = (): string | null => {
    if (!processRunning(proc, last === SESSION_ENDED)) {
      return SESSION_ENDED;
    }
    const entry = sessionStatus(dir, proc);
    const idle =
      entry && isIdleStatus(entry.status) && Date.now() - entry.statusUpdatedAt >= idleMs;
    return idle ? `its Claude session was idle for ${windowText(idleMs)}` : null;
  };
  return () => {
    const now = look();
    const reason = now !== null && now === last ? now : null;
    last = now;
    return reason === null ? null : { reason, session };
  };
}

/** One line in <home>/listeners.log when a listener stops by itself or is stopped. */
export function logStop(home: string, line: string): void {
  try {
    appendText(path.join(home, 'listeners.log'), `${new Date().toISOString()} ${line}\n`, 0o600);
  } catch {
    /* the stop still happens */
  }
}
