/**
 * What Claude Code's hooks know and the registry doesn't: that a session is waiting on you, or finished. The hook script
 * (`extras/hooks/board-status.sh`) writes `<home>/status/<session id>.json` on each event:
 *
 *   {session_id, at (ms since the epoch), state: "working" | "waiting" | "done", detail (the question, or null), event}
 *
 * The registry stays the arbiter of busy and idle, so a file is trusted only while it agrees with it (there is no clock
 * expiry: a session can honestly wait for hours). The hook and Claude Code share this Mac's clock, so `at` and the
 * registry's `statusAt` compare directly, with a few seconds of margin for the two changing at the same moment:
 *
 * - a session that is not live: ignored.
 * - `working`: ignored (busy already shows as working; a working file under an idle registry is a crashed turn).
 * - `waiting`: shown unless the registry changed after the file was written (a new turn began, so the file is old).
 * - `done`: shown only while the registry is not busy and has not changed since (a turn with no prompt hook is busy).
 *
 * Reading changes nothing; a gone session's file is swept a day later (`sweepHookStatuses`, run by `agent start` and
 * `agent sweep`), and the hook's SessionEnd removes it at once.
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { SourceStatus } from '../status-source.ts';
import type { LiveSession } from './live-sessions.ts';
import { asyncReads, type AsyncReads } from '../stores/fs/files.ts';
import { sweepSessionFiles } from './statusline.ts';

/** The registry's change and the hook's write can land in either order within this long. */
const SKEW_MS = 5000;
const DETAIL_MAX = 300;

/** What one status file says of a session, or null when it has none that counts (no file, broken, `working`, not a number). */
async function readFileFor(
  home: string,
  session: string,
  reads: AsyncReads,
): Promise<Record<string, unknown> | null> {
  if (!/^[A-Za-z0-9-]+$/.test(session)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(
      await reads.readFile(path.join(home, 'status', `${session}.json`)),
    );
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A status file's `waiting` or `done`, or null when it is not fresh enough to show for the session. */
function freshState(file: Record<string, unknown>, live: LiveSession): 'waiting' | 'done' | null {
  const wroteAt = typeof file.at === 'number' && Number.isFinite(file.at) ? file.at : null;
  if (wroteAt === null || (file.state !== 'waiting' && file.state !== 'done')) {
    return null;
  }
  const current = live.statusAt === null || wroteAt >= live.statusAt - SKEW_MS;
  return current && !(file.state === 'done' && live.status === 'busy') ? file.state : null;
}

/** The hook-reported Waiting and Done of the live sessions, by session id (async reads, so a timer can fire between the files). */
export async function readHookStatuses(
  home: string,
  sessions: LiveSession[],
  reads: AsyncReads = asyncReads,
): Promise<Map<string, SourceStatus>> {
  const found = new Map<string, SourceStatus>();
  const files = await Promise.all(sessions.map((live) => readFileFor(home, live.session, reads)));
  for (const [index, live] of sessions.entries()) {
    const file = files[index];
    if (!file) {
      continue;
    }
    const state = freshState(file, live);
    if (!state) {
      continue;
    }
    found.set(live.session, {
      status: state,
      detail:
        typeof file.detail === 'string' && file.detail ? file.detail.slice(0, DETAIL_MAX) : null,
    });
  }
  return found;
}

/** Whether the hook has written a status file for this session, whatever it says. */
export function hasHookFile(home: string, session: string): boolean {
  return (
    /^[A-Za-z0-9-]+$/.test(session) && existsSync(path.join(home, 'status', `${session}.json`))
  );
}

/** How many status files the hook has written (a gone session's, not yet swept, counts): 0 means it is not installed. */
export function hookFileCount(home: string): number {
  try {
    return readdirSync(path.join(home, 'status')).filter((name) => name.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

/** `hookFileCount` with an async read, for the build's load. */
export async function hookFileCountAsync(
  home: string,
  reads: AsyncReads = asyncReads,
): Promise<number> {
  try {
    return (await reads.readdir(path.join(home, 'status'))).filter((name) => name.endsWith('.json'))
      .length;
  } catch {
    return 0;
  }
}

/** Removes the day-old status files of sessions that are not live; the removed file names. */
export function sweepHookStatuses(
  home: string,
  live: () => Promise<Set<string>>,
  nowMs: number,
): Promise<string[]> {
  return sweepSessionFiles(home, 'status', live, nowMs);
}
