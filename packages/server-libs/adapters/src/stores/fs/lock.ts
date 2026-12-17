/* A waiter in the bridge blocks its HTTP server: about 2 s after a crash, or the store rule's `staleMs` when no `.who` names the dead holder. */
import path from 'node:path';
import { lockFolder } from './folder-lock.ts';
import { LOCK_RULES } from './lock-rule.ts';
import { readJson, writeJsonAtomic } from './json-file.ts';
import { ensureDir } from './files.ts';

/** The windows (see lock-rule.ts): stale at 30 s, a wait of 35 s (above stale, so a crashed holder's lock is taken first), old files at 2 s. */
const { waitMs: LOCK_WAIT_MS } = LOCK_RULES.store;

/** Test-only: the wait limit, so a test of the error does not wait 35 s. */
export const waitSeam = { limitMs: LOCK_WAIT_MS };

/** The locks this process holds, by path: how deep (a nested withLock on the same file runs at once). */
const held = new Map<string, number>();

/** The error for a wait that ran out: names the lock folder. */
function busy(lock: string): Error {
  return Object.assign(
    new Error(
      `${lock} has been held for over ${Math.round(waitSeam.limitMs / 1000)} s. If that process is not once-upon, remove the folder.`,
    ),
    { code: 'ELOCKBUSY' },
  );
}

/** the folder was released between the package's check and its stat (ENOENT on a `.lock` path) */
export function isLockRace(error: unknown): boolean {
  const { code, path: lockPath } = error as NodeJS.ErrnoException;
  return (
    code === 'ELOCKBUSY' ||
    (code === 'ENOENT' && typeof lockPath === 'string' && lockPath.endsWith('.lock'))
  );
}

/** Runs `work` while this process holds `<file>.lock`, and lets it go after, also when `work` throws. */
export function withLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  const depth = held.get(lock) ?? 0;
  let release: (() => void) | null = null;
  if (!depth) {
    ensureDir(path.dirname(file)); // the first write of a fresh home makes it (0700)
    release = lockFolder(file, { ...LOCK_RULES.store, waitMs: waitSeam.limitMs });
    if (!release) {
      throw busy(lock);
    }
  }
  held.set(lock, depth + 1);
  try {
    return work();
  } finally {
    if (depth) {
      held.set(lock, depth);
    } else {
      held.delete(lock);
      release?.();
    }
  }
}

export function updateJson<T, R>(file: string, fallback: T, change: (value: T) => R): R {
  return withLock(file, () => {
    const value = readJson<T>(file, fallback) ?? fallback;
    const before = JSON.stringify(value);
    const result = change(value);
    if (JSON.stringify(value) !== before) {
      writeJsonAtomic(file, value);
    }
    return result;
  });
}
