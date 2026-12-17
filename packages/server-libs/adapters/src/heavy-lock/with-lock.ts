import { heavyLockPath, type HeavyLane } from './paths.ts';
import { LOCK_RULES } from '../stores/fs/lock-rule.ts';
import { take } from './take.ts';

/** Not re-entrant: a caller inside `once-upon heavy` would wait on itself. */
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
