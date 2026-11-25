import { rmSync } from 'node:fs';
import path from 'node:path';
import { pidAlive } from '../os.ts';
import { heavyLockPath, holderFile, lstatSafe, ageMs, readdirSafe, readFileSafe } from './paths.ts';

/** A deploy waiter's record older than this is not believed (a reused pid, a hung deploy): the others take their turn. */
const DEPLOY_WAITER_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * The names of the runs holding a heavy lock now (the main lock and the browser lane), read from each `.who` as `take` writes it
 * (`<name> (3:40 PM): <command>`), and of the runs waiting for one, read from `<lock>-waiters/<name>.<pid>`. A holder shows only
 * while its lock folder is there, its `.who` belongs to it and its pid (the `.who`'s second line) still runs; a waiter only
 * while its pid runs (a waiter file of a dead pid is deleted here).
 */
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
    const who = holderFile(lock);
    const name = /^(\S+) \(/.exec(who.split('\n')[0])?.[1];
    const pid = Number(/^pid (\d+)$/m.exec(who)?.[1]);
    if (name && pid > 0 && pidAlive(pid)) {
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

/**
 * The waiters ahead of a run arriving now, plus itself, the holder not counted: a deploy waits behind only the deploys already
 * waiting, any other run behind every waiter.
 */
export function queuePosition(lock: string, deploy: boolean): number {
  const ahead = liveWaiters(lock).filter((waiter) => !deploy || waiter.deploy).length;
  return ahead + 1;
}

/**
 * Whether the lock there is stale by age but its holder's process (the pid on the `.who`'s second line) still runs: a holder
 * that stalled, for instance across a Mac's sleep, and has not touched the lock yet. It is not taken from.
 */
export function stalledHolderLives(lock: string, staleMs: number): boolean {
  if (ageMs(lock) <= staleMs) {
    return false;
  }
  const pid = Number(/^pid (\d+)$/m.exec(holderFile(lock))?.[1]);
  return pid > 0 && pidAlive(pid);
}
