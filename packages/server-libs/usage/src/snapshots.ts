/* A deploy switches the checkout before the old bridge stops, so a late flush could read the new version; such scripts are skipped (null). */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { lineCount, shaOf } from './lines.ts';

export interface Snapshot {
  sha: string;
  text: string;
  lines: number;
}

export function createSnapshots(root: string, startedAtMs: number) {
  const seen = new Map<string, Snapshot | null>();
  return {
    /** The kept copy of a file (relative to the checkout), taking it now the first time; null when it cannot be trusted. */
    of(relative: string): Snapshot | null {
      if (seen.has(relative)) {
        return seen.get(relative) ?? null;
      }
      let snapshot: Snapshot | null = null;
      try {
        const file = path.join(root, relative);
        if (statSync(file).mtimeMs <= startedAtMs) {
          const text = readFileSync(file, 'utf8');
          snapshot = { sha: shaOf(text), text, lines: lineCount(text) };
        }
      } catch {
        snapshot = null;
      }
      seen.set(relative, snapshot);
      return snapshot;
    },
  };
}
