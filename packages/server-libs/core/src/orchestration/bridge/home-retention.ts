// Each kind goes once its own end is a window old (terms/retention.ts); a file is re-read just before removal, so a late beat keeps it.
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import {
  CURSOR_FILE_WINDOW_MS,
  DEPLOY_LOG_WINDOW_MS,
  LISTENER_FILE_WINDOW_MS,
} from '@once-upon-a-diff/terms/retention';
import { sweepStatusLines } from '../../features/sessions/status-lines.ts';

const namesIn = (dir: string, keep: (name: string) => boolean): string[] => {
  try {
    return readdirSync(dir).filter(keep);
  } catch {
    return [];
  }
};

const isJson = (name: string) => name.endsWith('.json');
const isDeployLog = (name: string) => name.startsWith('deploy-') && name.endsWith('.log');

/** Removes the files of one folder whose own age (by `ageOf`, ms since now; null: unknown, the file stays) is over `window`; the removed names. */
function sweepFolder(
  { dir, names, window }: { dir: string; names: string[]; window: number },
  ageOf: (file: string) => number | null,
  dryRun: boolean,
): string[] {
  const removed: string[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const age = ageOf(file);
    if (age !== null && age > window) {
      if (!dryRun) {
        removeFile(file);
      }
      removed.push(name);
    }
  }
  return removed;
}

/** Ms since the `at` (an ISO time) the JSON file holds, read afresh; null when it holds none that parses. */
const atAge =
  (now: number) =>
  (file: string): number | null => {
    const beat = Date.parse(readJson<{ at?: string }>(file, {})?.at ?? '');
    return Number.isNaN(beat) ? null : now - beat;
  };

const mtimeAge =
  (now: number) =>
  (file: string): number | null => {
    try {
      return now - statSync(file).mtimeMs;
    } catch {
      return null;
    }
  };

/** Sweeps the home's per-consumer and per-session files; one report line per kind that lost files. With `dryRun` nothing is removed. */
export async function sweepHome(
  home: string,
  { now = Date.now(), dryRun = false }: { now?: number; dryRun?: boolean } = {},
): Promise<string[]> {
  const report: string[] = [];
  const say = (kind: string, removed: string[]) => {
    if (removed.length) {
      report.push(`${removed.length} ${kind} ${dryRun ? 'would go' : 'removed'}`);
    }
  };
  const listenersDir = path.join(home, 'listeners');
  const goneListeners = sweepFolder(
    { dir: listenersDir, names: namesIn(listenersDir, isJson), window: LISTENER_FILE_WINDOW_MS },
    atAge(now),
    dryRun,
  );
  say('listener files', goneListeners);
  const cursorsDir = path.join(home, 'cursors');
  // a cursor goes with, or after, its listener file (the same file name): one whose listener is still there stays
  const listenerNames = new Set(namesIn(listenersDir, isJson));
  const cursorNames = namesIn(cursorsDir, isJson).filter(
    (name) => !listenerNames.has(name) || goneListeners.includes(name),
  );
  say(
    'cursor files',
    sweepFolder(
      { dir: cursorsDir, names: cursorNames, window: CURSOR_FILE_WINDOW_MS },
      atAge(now),
      dryRun,
    ),
  );
  if (!dryRun) {
    say('status files', await sweepStatusLines(home, now));
  }
  const logsDir = path.join(home, 'logs');
  say(
    'deploy logs',
    sweepFolder(
      { dir: logsDir, names: namesIn(logsDir, isDeployLog), window: DEPLOY_LOG_WINDOW_MS },
      mtimeAge(now),
      dryRun,
    ),
  );
  return report;
}
