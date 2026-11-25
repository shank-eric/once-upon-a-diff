import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HEAVY_LANES = ['browser'] as const;
export type HeavyLane = (typeof HEAVY_LANES)[number];

/** Where the lock is: the main one, or a lane's own. */
export function heavyLockPath(env: NodeJS.ProcessEnv = process.env, lane?: HeavyLane): string {
  if (lane === 'browser') {
    return (
      env.ONCE_UPON_HEAVY_LOCK_BROWSER ||
      (env.ONCE_UPON_HEAVY_LOCK && `${env.ONCE_UPON_HEAVY_LOCK}-browser`) ||
      path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'heavy-run-browser.lock')
    );
  }
  return (
    env.ONCE_UPON_HEAVY_LOCK ||
    path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'heavy-run.lock')
  );
}

/** The holder's `<lock>.who`, when it was written for the lock there now (one older than the folder is a crashed holder's). */
export function holderFile(lock: string): string {
  try {
    const written = statSync(`${lock}.who`).mtimeMs;
    const made = statSync(lock).birthtimeMs;
    return made > written ? '' : readFileSafe(`${lock}.who`);
  } catch {
    return '';
  }
}

/** The holder's `who` text: the first line of its `.who`. */
export function holderOf(lock: string): string {
  return holderFile(lock).split('\n')[0].trim();
}

export function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function lstatSafe(file: string) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/** How long ago the folder was made or last changed (0 when it is gone). */
export function ageMs(file: string): number {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export function readFileSafe(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
