import fs, { rmSync } from 'node:fs';
import path from 'node:path';
import { pidAlive } from '../os.ts';
import { identityOf, removeJudged, type FolderIdentity } from '../stores/fs/folder-claim.ts';
import { heavyLockPath, holderFile, lstatSafe, readdirSafe, readFileSafe } from './paths.ts';

/** A deploy waiter's record older than this is not believed (a reused pid, a hung deploy): the others take their turn. */
const DEPLOY_WAITER_MAX_MS = 2 * 60 * 60 * 1000;

/** The name in the lock's `.who` when its pid still runs, else null. */
function liveHolderName(lock: string): string | null {
  const who = holderFile(lock);
  const name = /^(\S+) \(/.exec(who.split('\n')[0])?.[1];
  const pid = Number(/^pid (\d+)$/m.exec(who)?.[1]);
  return name && pid > 0 && pidAlive(pid) ? name : null;
}

export function heavyHolders(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const names = new Set<string>();
  for (const lane of [undefined, 'browser'] as const) {
    const lock = heavyLockPath(env, lane);
    for (const waiter of liveWaiters(lock)) {
      names.add(waiter.name);
    }
    if (!lstatSafe(lock)?.isDirectory()) {
      continue;
    }
    const name = liveHolderName(lock);
    if (name) {
      names.add(name);
    }
  }
  return names;
}

interface Waiter {
  name: string;
  /** the file's name in `<lock>-waiters`: `<name>.<pid>` */
  file: string;
  deploy: boolean;
  mtimeMs: number;
}

/** The runs waiting for the lock whose pid still runs (a dead pid's record is deleted here). */
export function liveWaiters(lock: string): Waiter[] {
  const waiters: Waiter[] = [];
  for (const entry of readdirSafe(`${lock}-waiters`)) {
    const match = /^(\S+)\.(\d+)$/.exec(entry);
    if (!match) {
      continue;
    }
    const file = path.join(`${lock}-waiters`, entry);
    if (!pidAlive(Number(match[2]))) {
      rmSync(file, { force: true });
      continue;
    }
    waiters.push({
      name: match[1],
      file: entry,
      deploy: readFileSafe(file).trim() === 'deploy',
      mtimeMs: lstatSafe(file)?.mtimeMs ?? 0,
    });
  }
  return waiters;
}

/** Whether a deploy other than `own` (a waiter file name) is waiting: a run that is not a deploy lets it go first. */
export function deployAhead(lock: string, own: string): boolean {
  const now = Date.now();
  return liveWaiters(lock).some(
    (waiter) => waiter.deploy && waiter.file !== own && now - waiter.mtimeMs < DEPLOY_WAITER_MAX_MS,
  );
}

export function queuePosition(lock: string, deploy: boolean): number {
  const ahead = liveWaiters(lock).filter((waiter) => !deploy || waiter.deploy).length;
  return ahead + 1;
}

/** Whether the lock there belongs to a process other than this one that still runs (the pid on the `.who`'s second line). */
function otherHolderLives(lock: string): boolean {
  const pid = Number(/^pid (\d+)$/m.exec(holderFile(lock))?.[1]);
  return pid > 0 && pid !== process.pid && pidAlive(pid);
}

/** a lock whose holder still runs (even stalled across a sleep) is never taken from */
export function lockFsSparingLiveHolders(lock: string): typeof fs {
  let seen: FolderIdentity | undefined;
  let own = false;
  return {
    ...fs,
    mkdir: ((file: string, ...rest: unknown[]) => {
      const done = rest.pop() as (err: Error | null) => void;
      (fs.mkdir as (...args: unknown[]) => void)(file, ...rest, (err: Error | null) => {
        if (!err && file === lock) {
          seen = identityOf(file) ?? undefined;
          own = true;
        }
        done(err);
      });
    }) as typeof fs.mkdir,
    stat: ((file: string, ...rest: unknown[]) => {
      const done = rest.pop() as (err: Error | null, stat?: fs.Stats) => void;
      (fs.stat as (...args: unknown[]) => void)(
        file,
        ...rest,
        (err: Error | null, stat?: fs.Stats) => {
          if (stat && file === lock) {
            seen = { ino: stat.ino, birthtimeMs: stat.birthtimeMs };
          }
          if (stat && file === lock && otherHolderLives(lock)) {
            stat.mtimeMs = Date.now();
            stat.mtime = new Date(stat.mtimeMs);
          }
          done(err, stat);
        },
      );
    }) as typeof fs.stat,
    rmdir: ((file: string, ...rest: unknown[]) => {
      if (file === lock && seen) {
        const done = rest.pop() as (err: Error | null) => void;
        try {
          removeJudged(file, seen, own);
          seen = undefined;
          done(null);
        } catch (error) {
          done(error as Error);
        }
        return;
      }
      (fs.rmdir as (...args: unknown[]) => void)(file, ...rest);
    }) as typeof fs.rmdir,
  };
}
