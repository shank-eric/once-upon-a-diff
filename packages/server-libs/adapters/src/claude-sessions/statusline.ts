/**
 * What Claude Code's status line knows and the registry doesn't: each session's context use and the account's usage
 * limits. A status line script copies them, on every render, into `<home>/statusline/<session id>.json`:
 *
 *   {session_id, at (seconds), context (% used), rate_limits: {five_hour: {used_percentage, resets_at (seconds)},
 *    seven_day: {...}}}
 *
 * (Claude Code gives the script these as `context_window.used_percentage` and `rate_limits` on stdin; the README's
 * "Board status line" has the lines to add.) The board reads the live sessions' files: each one's context goes on its
 * session, and the usage is the freshest file's. Reading changes nothing: a file whose session is gone is removed once it is a
 * day old by `sweepStatusLines`, which `once-upon agent start` and `agent sweep` run.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import type { BoardUsage } from '@once-upon-a-diff/contracts/types';
import { asyncReads, removeFile, type AsyncReads } from '../stores/fs/files.ts';

/** Usage older than this is not shown: no session has rendered its status line since. */
const USAGE_FRESH_MS = 6 * 3600 * 1000;
/** A gone session's file is removed after this (by the sweep, never by a read). */
export const GONE_MS = DAY_MS;

const SESSION_FILE = /^([A-Za-z0-9-]+)\.json$/;
/** The status line script writes `<id>.json.<pid>.tmp` and renames it; a script killed between the two leaves the temp file behind. */
const LEFTOVER_TEMP = /^[A-Za-z0-9-]+\.json\.\d+\.tmp$/;

const percent = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(100, Math.round(value))
    : null;

/** A limit as the status line gave it: {used_percentage, resets_at (seconds)}, or null. */
function limitOf(value: unknown): { percent: number; resets_at: string | null } | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { used_percentage: used, resets_at: resets } = value as Record<string, unknown>;
  const shown = percent(used);
  if (shown === null) {
    return null;
  }
  return {
    percent: shown,
    resets_at:
      typeof resets === 'number' && Number.isFinite(resets)
        ? new Date(resets * 1000).toISOString()
        : null,
  };
}

type StatusLines = { context: Map<string, number>; usage: BoardUsage | null };

/** One status line file's text parsed to an object, or null when it is not one. */
function parseLine(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The live sessions' context use and the freshest usage from the files' parsed lines, by session id. */
function foldLines(lines: [string, Record<string, unknown>][], nowMs: number): StatusLines {
  const context = new Map<string, number>();
  let usage: BoardUsage | null = null;
  let usageAt = -Infinity;
  for (const [id, line] of lines) {
    const used = percent(line.context);
    if (used !== null) {
      context.set(id, used);
    }
    const lineAt = typeof line.at === 'number' && Number.isFinite(line.at) ? line.at * 1000 : NaN;
    const limits = (line.rate_limits || {}) as Record<string, unknown>;
    const fiveHour = limitOf(limits.five_hour);
    const sevenDay = limitOf(limits.seven_day);
    if ((fiveHour || sevenDay) && lineAt > usageAt && nowMs - lineAt < USAGE_FRESH_MS) {
      usageAt = lineAt;
      usage = {
        five_hour: fiveHour,
        seven_day: sevenDay,
        at: new Date(lineAt).toISOString(),
      };
    }
  }
  return { context, usage };
}

/** The names in the folder that are a live session's status line file, as [session id, file]. */
function liveFiles(dir: string, names: string[], live: Set<string>): [string, string][] {
  const files: [string, string][] = [];
  for (const name of names) {
    const match = SESSION_FILE.exec(name);
    if (match && live.has(match[1])) {
      files.push([match[1], path.join(dir, name)]);
    }
  }
  return files;
}

/** The live sessions' context use by session id, and the freshest usage limits (null when none is fresh); async reads, so the event loop (and a timer) runs between the files. */
export async function readStatusLines(
  home: string,
  live: Set<string>,
  nowMs: number,
  reads: AsyncReads = asyncReads,
): Promise<StatusLines> {
  const dir = path.join(home, 'statusline');
  let names: string[];
  try {
    names = await reads.readdir(dir);
  } catch {
    return foldLines([], nowMs);
  }
  // in the folder's order, so a tie in the usage is settled as the sync read settles it
  const read = await Promise.all(
    liveFiles(dir, names, live).map(
      async ([id, file]): Promise<[string, Record<string, unknown>] | null> => {
        try {
          const line = parseLine(await reads.readFile(file));
          return line ? [id, line] : null;
        } catch {
          return null; // unreadable: left out
        }
      },
    ),
  );
  const lines = read.filter((one) => one !== null);
  return foldLines(lines, nowMs);
}

/** The ids of the sessions whose status line file was written less than `USAGE_FRESH_MS` ago (by the file's own mtime). */
export function freshStatusLineIds(home: string, nowMs: number): Set<string> {
  const fresh = new Set<string>();
  const dir = path.join(home, 'statusline');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return fresh;
  }
  for (const name of names) {
    const match = SESSION_FILE.exec(name);
    try {
      if (match && nowMs - statSync(path.join(dir, name)).mtimeMs < USAGE_FRESH_MS) {
        fresh.add(match[1]);
      }
    } catch {
      /* gone already */
    }
  }
  return fresh;
}

/** A field of a parsed JSON value, null when the value is not an object. */
function fieldOf(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : null;
}

/**
 * Claude Code's own status line setting, `statusLine.command` in `<config dir>/settings.json`: the command, '' when the
 * setting is there without one, null when there is none, 'unreadable' when the file is there and cannot be used.
 */
export function claudeStatusLine(configDir: string): string | null | 'unreadable' {
  let text: string;
  try {
    text = readFileSync(path.join(configDir, 'settings.json'), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const line = fieldOf(parsed, 'statusLine');
    if (line === undefined || line === null) {
      return null;
    }
    const command = fieldOf(line, 'command');
    return typeof command === 'string' ? command : '';
  } catch {
    return 'unreadable';
  }
}

/**
 * Removes the status line files of sessions that are gone and a day old: the sweep that used to ride on the board's read.
 * `live` is asked only when some file is that old, so the usual run never looks at the sessions. Returns the removed names.
 */
export function sweepStatusLines(
  home: string,
  live: () => Promise<Set<string>>,
  nowMs: number,
): Promise<string[]> {
  return sweepSessionFiles(home, 'statusline', live, nowMs);
}

/** The same sweep for any `<home>/<folder>/<session id>.json` family (the status line's, the status hook's). */
export async function sweepSessionFiles(
  home: string,
  folder: string,
  live: () => Promise<Set<string>>,
  nowMs: number,
): Promise<string[]> {
  const dir = path.join(home, folder);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const old: { name: string; session: string; file: string }[] = [];
  const removed: string[] = [];
  for (const name of names) {
    const match = SESSION_FILE.exec(name);
    const file = path.join(dir, name);
    try {
      if (nowMs - statSync(file).mtimeMs <= GONE_MS) {
        continue;
      }
      if (LEFTOVER_TEMP.test(name)) {
        // a day-old temp file is never a live write, whoever its session is
        removeFile(file);
        removed.push(name);
      } else if (match) {
        old.push({ name, session: match[1], file });
      }
    } catch {
      /* gone already */
    }
  }
  if (!old.length) {
    return removed;
  }
  const alive = await live();
  for (const one of old) {
    if (!alive.has(one.session)) {
      removeFile(one.file);
      removed.push(one.name);
    }
  }
  return removed;
}
