// A hidden tab sends a slow 'still open' signal, so only a closed tab or stopped timers let the idle window run out (ADR-6).
import { repoKey } from '@once-upon-a-diff/terms/ids';
import { isFixClaimed, readFixes } from '@once-upon-a-diff/state/queues/requests/fixes/index';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { readJson, writeFileAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { plural } from '@once-upon-a-diff/terms/text';
import path from 'node:path';
import { SEEN_WRITE_MS } from '@once-upon-a-diff/terms/timing';
import { approvalAtTip, type TipReader } from '@once-upon-a-diff/stories/story-state';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { ensureDir, appendText } from '@once-upon-a-diff/adapters/stores/fs/files';
import { windowText } from './session-watch.ts';

export { SESSION_ENDED, SESSION_IDLE_MS, sessionWatch } from './session-watch.ts';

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

/** Why the story's listener should stop now, or null: never that no page shows it. */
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
  return approvalAtTip(stories, story, readMeta(dir), { tipReader })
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

/** Null while the repo has a fix request or a build in hand, even past the idle window. */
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

/** One line in <home>/listeners.log when a listener stops by itself or is stopped. */
export function logStop(home: string, line: string): void {
  try {
    appendText(path.join(home, 'listeners.log'), `${new Date().toISOString()} ${line}\n`, 0o600);
  } catch {
    /* the stop still happens */
  }
}
