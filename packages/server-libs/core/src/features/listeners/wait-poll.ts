import { watch } from 'node:fs';
import { isLockRace } from '@once-upon-a-diff/adapters/stores/fs/lock';

const POLL_MS = 2000;

/**
 * The poll in ms from a seconds value: only a finite number from 10 ms to an hour counts, anything else (NaN, Infinity,
 * 0, a negative, a delay setTimeout would clamp to 1 ms) is the default, so a bad ONCE_UPON_WAIT_POLL cannot spin the wait.
 */
export function pollMsOf(seconds: number | undefined): number {
  const millis = seconds === undefined ? NaN : Math.round(seconds * 1000);
  return Number.isFinite(millis) && millis >= 10 && millis <= 3_600_000 ? millis : POLL_MS;
}

/** Resolves after `millis`. */
export const pause = (millis: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, millis));

/** The pause after the Nth lock race in a row: longer each time, never past the poll. */
export const raceBackoff = (races: number, pollMs: number) =>
  Math.min(pollMs, 100 * 2 ** Math.min(races, 6));

/**
 * Runs a step that takes a lock, trying again after a growing pause while it only loses a race for the lock (many waits at
 * once). Used for the hand-off steps, which must not be dropped once the cursor has moved past their entries.
 */
export async function untilFree<T>(step: () => T, pollMs: number): Promise<T> {
  for (let races = 1; ; races += 1) {
    try {
      return step();
    } catch (error) {
      if (!isLockRace(error)) {
        throw error;
      }
      await pause(raceBackoff(races, pollMs));
    }
  }
}

/** Resolves when the inbox file changes, or after `pollMs`. */
export const inboxChange = (file: string, pollMs: number) =>
  new Promise<void>((resolve) => {
    const watcher = watch(file, () => {
      watcher.close();
      resolve();
    });
    setTimeout(() => {
      watcher.close();
      resolve();
    }, pollMs);
  });
