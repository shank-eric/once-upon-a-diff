import { mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { decideTaken } from '../stores/fs/folder-lock.ts';
import { LOCK_RULES } from '../stores/fs/lock-rule.ts';
import { holderOf } from './paths.ts';
import { deployAhead, queuePosition, stalledHolderLives } from './queue.ts';

export const wait = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

/** What a run that took the lock learned of its wait. */
export interface Waited {
  waitedMs: number;
  /** the queue position on arrival (see the header); 0 when it did not wait */
  position: number;
  /** who it waited for, as it said ("" when it did not wait) */
  holder: string;
}

/** What `take` needs: the lock's path, who asks, and how it polls and tells. */
export interface TakeOptions {
  lock: string;
  who: string;
  pollMs: number;
  staleMs: number;
  waiting: (holder: string) => void;
  lost: () => void;
  deploy?: boolean;
}

/** Takes the lock, waiting for a holder to finish (`waiting` hears who, once), and returns the release and what the wait was. */
export async function take({
  lock,
  who,
  pollMs,
  staleMs,
  waiting,
  lost,
  deploy = false,
}: TakeOptions): Promise<{ release: () => Promise<void>; waited: Waited }> {
  mkdirSync(path.dirname(lock), { recursive: true });
  const waited: Waited = { waitedMs: 0, position: 0, holder: '' };
  const name = /^(\S+)/.exec(who)?.[1];
  const own = name ? `${name}.${process.pid}` : '';
  const started = Date.now();
  let said = false;
  let waiter = '';
  try {
    const release = await takeLoop();
    if (said) {
      waited.waitedMs = Date.now() - started;
    }
    return { release, waited };
  } finally {
    if (waiter) {
      rmSync(waiter, { force: true });
      try {
        rmdirSync(path.dirname(waiter)); // only when it is empty: the last waiter out leaves nothing behind
      } catch {
        // others wait too
      }
    }
  }

  async function takeLoop(): Promise<() => Promise<void>> {
    for (;;) {
      let yielded = false;
      try {
        if (!deploy && deployAhead(lock, own)) {
          yielded = true;
          throw Object.assign(new Error('a deploy waits'), { code: 'ELOCKED' });
        }
        if (stalledHolderLives(lock, staleMs)) {
          throw Object.assign(new Error('the holder is alive'), { code: 'ELOCKED' });
        }
        const release = await lockfile.lock(lock, {
          lockfilePath: lock,
          realpath: false,
          stale: staleMs,
          onCompromised: lost,
        });
        writeFileSync(`${lock}.who`, `${who.replace(/\s+/g, ' ')}\npid ${process.pid}\n`);
        return async () => {
          rmSync(`${lock}.who`, { force: true });
          try {
            await release();
          } catch {
            // taken over after a stall: nothing of ours is left to remove
          }
        };
      } catch (err) {
        const decision = decideTaken(err, lock, LOCK_RULES.heavy);
        if (decision === 'retry') {
          continue; // a file or a link where the folder belongs
        }
        if (decision === 'throw') {
          throw err;
        }
      }
      if (!said) {
        waited.position = queuePosition(lock, deploy);
        if (name) {
          try {
            mkdirSync(`${lock}-waiters`, { recursive: true });
            waiter = path.join(`${lock}-waiters`, own);
            writeFileSync(waiter, deploy ? 'deploy' : '');
          } catch {
            waiter = '';
          }
        }
        waited.holder = holderOf(lock) || (yielded ? 'a deploy' : 'another heavy run');
        waiting(waited.holder);
        said = true;
      }
      await wait(pollMs);
    }
  }
}
