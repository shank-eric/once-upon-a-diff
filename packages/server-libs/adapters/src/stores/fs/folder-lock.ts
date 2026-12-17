/* a dead holder's pid in `<lock>.who` makes it stale after DEAD_STALE_MS */
import { lstatSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as fs from 'node:fs';
import type { Stats } from 'node:fs';
import lockfile from 'proper-lockfile';
import { pidAlive } from '../../os.ts';
import { identityOf, isSameFolder, removeJudged, type FolderIdentity } from './folder-claim.ts';
import type { LockRule } from './lock-rule.ts';

const STEP_MS = 5;
const DEAD_STALE_MS = 2_000; // a lock whose holder's pid is dead is stale at this age

/** Waits a few milliseconds, blocking this thread: the callers are sync. */
function pause(millis: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millis);
}

/** by kind and never recursively (that could delete a fresh lock); a filled folder only if still the one judged */
export function removeLeftover(lock: string): boolean {
  try {
    const seen = lstatSync(lock);
    if (!seen.isDirectory()) {
      unlinkSync(lock);
      return true;
    }
    const names = readdirSync(lock);
    if (names.length === 0) {
      return false; // empty: the package's own lock
    }
    for (const name of names) {
      try {
        unlinkSync(path.join(lock, name));
      } catch {
        // gone since: another waiter is clearing it too
      }
    }
    removeJudged(lock, { ino: seen.ino, birthtimeMs: seen.birthtimeMs });
    return true;
  } catch {
    return false; // gone since, or not removable (a folder made since): the package's next try says what is wrong
  }
}

export function clearLeftover(lock: string, olderThanMs: number): boolean {
  try {
    if (Date.now() - lstatSync(lock).mtimeMs <= olderThanMs) {
      return false;
    }
  } catch {
    return false; // gone since
  }
  return removeLeftover(lock);
}

/** Whether the entry at `lock` may be cleared as a leftover: a folder only when the rule says so (the heavy lock's holder files live in one). */
function isClearable(lock: string, rule: LockRule): boolean {
  if (rule.clearsFolders) {
    return true;
  }
  try {
    return !lstatSync(lock).isDirectory();
  } catch {
    return false; // gone since
  }
}

/** What a lock attempt that failed means: `retry` (a leftover was cleared), `wait` (a holder has it) or `throw`. */
export type TakenDecision = 'retry' | 'wait' | 'throw';

/** Decides what to do after the package refused the lock at `lock`: clear a leftover, wait for a holder, or give up on the error. */
export function decideTaken(error: unknown, lock: string, rule: LockRule): TakenDecision {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ELOCKED' || code === 'ENOTDIR' || code === 'ENOTEMPTY') {
    if (isClearable(lock, rule) && clearLeftover(lock, rule.leftoverMs)) {
      return 'retry';
    }
  }
  return code === 'ELOCKED' ? 'wait' : 'throw';
}

/** The pid in `<lock>.who`, for the folder there now (a `.who` older than the folder belongs to an earlier lock); 0 when none. */
function holderOf(lock: string, folder?: Stats): number {
  try {
    if ((folder ?? statSync(lock)).birthtimeMs > statSync(`${lock}.who`).mtimeMs) {
      return 0;
    }
    const pid = Number(readFileSync(`${lock}.who`, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0; // no lock, no `.who`, or unreadable: the age rule stands
  }
}

/** The identity of the lock folder there now when `<lock>.who` names a dead process for it, else null (the short stale age is for that folder only). */
function deadHolderFolder(lock: string): FolderIdentity | null {
  try {
    const folder = statSync(lock);
    const pid = holderOf(lock, folder);
    return pid === 0 || pidAlive(pid) ? null : { ino: folder.ino, birthtimeMs: folder.birthtimeMs };
  } catch {
    return null; // gone since
  }
}

/** A stat that finds another folder (a new holder) reads as fresh. A live holder can't refresh the mtime instead: its work is sync, so the package's timer never runs. */
export function fsJudging(lock: string, dead: FolderIdentity | null): Record<string, unknown> {
  const judged = path.resolve(lock); // the package stats the resolved path, whatever form the caller gave
  let seen: FolderIdentity | undefined;
  let own = false;
  return {
    ...fs,
    mkdirSync: (target: string, ...rest: unknown[]) => {
      (fs.mkdirSync as (...args: unknown[]) => unknown)(target, ...rest);
      if (path.resolve(target) === judged) {
        seen = identityOf(target) ?? undefined;
        own = true;
      }
    },
    statSync: (target: string) => {
      const stat = fs.statSync(target);
      const isLock = path.resolve(target) === judged;
      if (isLock) {
        seen = { ino: stat.ino, birthtimeMs: stat.birthtimeMs };
      }
      if (
        isLock &&
        dead &&
        !isSameFolder(stat, dead) &&
        Date.now() - stat.mtimeMs > DEAD_STALE_MS
      ) {
        const fresh = new Date();
        return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
          mtime: fresh,
          mtimeMs: fresh.getTime(),
        });
      }
      return stat;
    },
    rmdirSync: (target: string) => {
      if (path.resolve(target) === judged && seen) {
        removeJudged(target, seen, own);
        seen = undefined;
        return;
      }
      fs.rmdirSync(target);
    },
  };
}

/** Writes this pid's `.who` for the lock just made; a failure is not worth the lock (the age rule then stands). */
function nameHolder(lock: string): void {
  try {
    writeFileSync(`${lock}.who`, `${process.pid}\n`);
  } catch {
    // the holder is then judged by age alone, as before
  }
}

export function lockFolder(file: string, options: LockRule): (() => void) | null {
  const until = Date.now() + options.waitMs;
  for (;;) {
    try {
      const dead = deadHolderFolder(`${file}.lock`);
      const release = lockfile.lockSync(file, {
        realpath: false,
        stale: dead ? DEAD_STALE_MS : options.staleMs,
        fs: fsJudging(`${file}.lock`, dead),
        onCompromised: () => {}, // nothing to do: the work in hand goes on, and its release lets go of nothing then
      });
      nameHolder(`${file}.lock`);
      return () => {
        try {
          if (holderOf(`${file}.lock`) === process.pid) {
            unlinkSync(`${file}.lock.who`);
          }
          release();
        } catch {
          // taken over as stale, or already gone: nothing of ours is left to remove
        }
      };
    } catch (error) {
      const decision = decideTaken(error, `${file}.lock`, options);
      if (decision === 'retry') {
        continue;
      }
      if (decision === 'throw') {
        throw error;
      }
    }
    if (Date.now() > until) {
      return null;
    }
    pause(STEP_MS);
  }
}
