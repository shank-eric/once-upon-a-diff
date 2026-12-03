import { heavyLockPath, type HeavyLane } from './paths.ts';
import { LOCK_RULES } from '../stores/fs/lock-rule.ts';
import { take } from './take.ts';

/**
 * Runs `work` while holding the heavy lock (the main one, or a lane's), for a caller that has work of its own to do under it
 * instead of a command to hand to `runHeavy`: takes its turn like any heavy run, and frees the lock when `work` ends or throws.
 * The lock is not re-entrant: a caller already inside `once-upon heavy` would wait on itself.
 */
export async function withHeavyLock<T>(
  name: string,
  lane: HeavyLane | undefined,
  work: () => Promise<T>,
  options: { say?: (line: string) => void; env?: NodeJS.ProcessEnv } = {},
): Promise<T> {
  const { say = () => undefined, env = process.env } = options;
  const poll = Number(env.ONCE_UPON_HEAVY_POLL);
  const stale = Number(env.ONCE_UPON_HEAVY_STALE_MS);
  const taken = await take({
    lock: heavyLockPath(env, lane),
    who: `${name} (${new Date().toLocaleTimeString()}): ${name}`,
    pollMs: (poll > 0 ? poll : 5) * 1000,
    staleMs: stale > 0 ? stale : LOCK_RULES.heavy.staleMs,
    waiting: (holder) =>
      say(`once-upon heavy${lane ? ` (${lane} lane)` : ''}: waiting for ${holder}`),
    lost: () => say('once-upon heavy: the lock was taken over while this run held it (it stalled)'),
  });
  try {
    return await work();
  } finally {
    await taken.release();
  }
}
