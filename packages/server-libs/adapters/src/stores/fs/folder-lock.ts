/*
 * The sync lock on a file's `<file>.lock` folder, shared by the store lock (lock.ts) and the usage lock (usage-file.ts), with the rule of lock-rule.ts: the
 * proper-lockfile package makes the folder (mkdir, so only one process can), judges it stale by its age alone (nothing in it
 * names a holder) and removes it on release. This file adds what the package's sync API lacks, a wait (it refuses `retries`),
 * and clears what an earlier version of once-upon left at the lock path: a lock FILE, or a folder with files in it, which the
 * package would neither judge nor remove (its stale takeover is an `rmdir`).
 *
 * A holder stalled past `staleMs` can lose its lock to another process. Its release then fails, and the release here swallows that.
 *
 * The holder writes its pid beside the folder, in `<lock>.who` (as the heavy lock does). When that pid is not alive the lock
 * counts as stale after DEAD_STALE_MS, so a killed CLI blocks waiters for about 2 s, not `staleMs`. The package still does the
 * judging and the taking (its removal goes through folder-claim.ts); a lock with a live holder, or no `.who` for its folder, keeps `staleMs`.
 * The short age is tied to the folder judged dead (its inode): if another holder has made a new folder since, the package's
 * stat of it reads fresh, so a stalled waiter never takes a live holder's lock at 2 s. (Live holders cannot refresh the lock's
 * mtime instead: their work is sync, so the package's update timer never runs while they hold.)
 */
import {
  lstatSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import * as fs from 'node:fs';
import type { Stats } from 'node:fs';
import lockfile from 'proper-lockfile';
import { pidAlive } from '../../os.ts';
import { identityOf, removeJudged, type FolderIdentity } from './folder-claim.ts';
import type { LockRule } from './lock-rule.ts';

const STEP_MS = 5;
const DEAD_STALE_MS = 2_000; // a lock whose holder's pid is dead is stale at this age

/** Waits a few milliseconds, blocking this thread: the callers are sync. */
function pause(millis: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millis);
}

/**
 * Removes what an earlier version left at the lock path, by its kind, never with a recursive remove (which could delete a fresh
 * lock another process made since it was judged): a file or symlink is unlinked (that fails on a folder made since), a folder
 * with files in it has its files unlinked and is then removed only if it is still the folder judged. An empty folder is the
 * package's own kind of lock and is left alone. Says whether it removed anything.
 */
export function removeLeftover(lock: string): boolean {
  try {
    const seen = lstatSync(lock);
    if (!seen.isDirectory()) {
      unlinkSync(lock);
      return true;
    }
    const names = readdirSync(lock);
    if (names.length === 0) {
      return false;
    }
    for (const name of names) {
      try {
        unlinkSync(path.join(lock, name));
      } catch {
        // gone since: another waiter is clearing it too
      }
    }
    if (lstatSync(lock).ino !== seen.ino) {
      return true; // replaced by another process's new lock while we cleared: it is not ours to remove
    }
    rmdirSync(lock);
    return true;
  } catch {
    return false; // gone since, or not removable (a folder made since): the package's next try says what is wrong
  }
}

/** Removes a leftover once it is over `olderThanMs` old (see removeLeftover). */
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

/** The inode of the lock folder there now when `<lock>.who` names a dead process for it, else 0 (the short stale age is for that folder only). */
function deadHolderIno(lock: string): number {
  try {
    const folder = statSync(lock);
    const pid = holderOf(lock, folder);
    return pid === 0 || pidAlive(pid) ? 0 : folder.ino;
  } catch {
    return 0; // gone since
  }
}

/**
 * The `fs` for the package when `lock` was judged dead at `ino`: a stat of the lock path that finds another folder (a new
 * holder took it since) and an age past DEAD_STALE_MS reads as fresh, so the short age never takes a live holder's lock.
 * (A live holder cannot refresh the mtime itself: its work is sync, so the package's update timer never runs.)
 */
export function fsJudging(lock: string, ino: number): Record<string, unknown> {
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
      if (isLock && ino > 0 && stat.ino !== ino && Date.now() - stat.mtimeMs > DEAD_STALE_MS) {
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

/**
 * Takes `<file>.lock`, waiting up to `waitMs` for a holder, and returns the release (which never throws), or null when the
 * wait ran out. Any other trouble throws at once (a folder that cannot be written is not waited for). The file need not
 * exist. `leftoverMs` is how old a lock file or filled folder from an earlier version must be before it is cleared away.
 */
export function lockFolder(file: string, options: LockRule): (() => void) | null {
  const until = Date.now() + options.waitMs;
  for (;;) {
    try {
      const deadIno = deadHolderIno(`${file}.lock`);
      const release = lockfile.lockSync(file, {
        realpath: false,
        stale: deadIno > 0 ? DEAD_STALE_MS : options.staleMs,
        fs: fsJudging(`${file}.lock`, deadIno),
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
