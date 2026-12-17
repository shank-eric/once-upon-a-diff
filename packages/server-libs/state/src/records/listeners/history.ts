/** The board only reads this file; entries older than HISTORY_DAYS are dropped. */
import { repoKey } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { DAY_MS, WEEK_DAYS } from '@once-upon-a-diff/terms/retention';
import { readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { updateJson } from '@once-upon-a-diff/adapters/stores/fs/lock';

export const HISTORY_DAYS = WEEK_DAYS;

interface HistoryEntry {
  repo: string;
  consumer: string;
  started_at: string;
  last_seen: string;
}
export type History = Record<string, HistoryEntry>;

const file = (home: string) => path.join(home, 'listener-history.json');

/** The remembered repos, the recent ones only. */
export function readHistory(home: string, now = Date.now()): History {
  const all = readJson<History>(file(home), {}) || {};
  const kept: History = {};
  for (const [key, entry] of Object.entries(all)) {
    if (entry && now - Date.parse(entry.last_seen) < HISTORY_DAYS * DAY_MS) {
      kept[key] = entry;
    }
  }
  return kept;
}

/** `gapMs` is more than a handover can take, since nothing notes the repo while a session works on what its wait handed it. */
export function noteListener(
  home: string,
  repo: string,
  consumer: string,
  { now = Date.now(), gapMs = 60 * 1000 }: { now?: number; gapMs?: number } = {},
): void {
  const key = repoKey(repo);
  try {
    updateJson(file(home), {} as History, (all) => {
      for (const [name, entry] of Object.entries(all)) {
        if (!entry || now - Date.parse(entry.last_seen) >= HISTORY_DAYS * DAY_MS) {
          delete all[name];
        }
      }
      const before = all[key];
      if (
        before &&
        before.consumer === consumer &&
        now - Date.parse(before.last_seen) < 20 * 1000
      ) {
        return; // noted a moment ago: a heartbeat comes every few seconds
      }
      const continuing = before && now - Date.parse(before.last_seen) < gapMs;
      all[key] = {
        repo,
        consumer,
        started_at: continuing ? before.started_at : new Date(now).toISOString(),
        last_seen: new Date(now).toISOString(),
      };
    });
  } catch {
    /* the history is a convenience */
  }
}
