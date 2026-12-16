import { mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { decideTaken } from '../stores/fs/folder-lock.ts';
import { LOCK_RULES } from '../stores/fs/lock-rule.ts';
import { holderOf } from './paths.ts';
import { deployAhead, lockFsSparingLiveHolders, queuePosition } from './queue.ts';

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

/** What one try at the lock came to: the release, or why it did not get it. */
type Attempt = { release: () => Promise<void> } | 'retry' | 'waits' | 'yielded';

/** One try at the lock: `yielded` when a waiting deploy went first, `retry` when a file or link stood where the folder belongs. */
async function attempt(options: TakeOptions, own: string): Promise<Attempt> {
  const { lock, who, staleMs, lost, deploy } = options;
  let yielded = false;
  try {
    if (!deploy && deployAhead(lock, own)) {
      yielded = true;
      throw Object.assign(new Error('a deploy waits'), { code: 'ELOCKED' });
    }
    const release = await lockfile.lock(lock, {
      lockfilePath: lock,
      realpath: false,
      stale: staleMs,
      fs: lockFsSparingLiveHolders(lock),
      onCompromised: lost,
    });
    writeFileSync(`${lock}.who`, `${who.replace(/\s+/g, ' ')}\npid ${process.pid}\n`);
    return {
      release: async () => {
        rmSync(`${lock}.who`, { force: true });
        try {
          await release();
        } catch {
          // taken over after a stall: nothing of ours is left to remove
        }
      },
    };
  } catch (err) {
    const decision = decideTaken(err, lock, LOCK_RULES.heavy);
    if (decision === 'throw') {
      throw err;
    }
    if (decision === 'retry') {
      return 'retry';
    }
    return yielded ? 'yielded' : 'waits';
  }
}

/** A run's standing in the queue: what it has told and the waiter file it left. */
interface Queueing {
  waited: Waited;
  said: boolean;
  waiter: string;
}

/** Joins the queue on the first miss: the position on arrival, the waiter file (when the run has a name) and who it waits for. */
function joinQueue(options: TakeOptions, own: string, queueing: Queueing, yielded: boolean): void {
  const { lock, deploy = false } = options;
  queueing.waited.position = queuePosition(lock, deploy);
  if (own) {
    try {
      mkdirSync(`${lock}-waiters`, { recursive: true });
      queueing.waiter = path.join(`${lock}-waiters`, own);
      writeFileSync(queueing.waiter, deploy ? 'deploy' : '');
    } catch {
      queueing.waiter = '';
    }
  }
  queueing.waited.holder = holderOf(lock) || (yielded ? 'a deploy' : 'another heavy run');
  options.waiting(queueing.waited.holder);
  queueing.said = true;
}

async function takeLoop(
  options: TakeOptions,
  own: string,
  queueing: Queueing,
): Promise<() => Promise<void>> {
  for (;;) {
    const tried = await attempt(options, own);
    if (typeof tried === 'object') {
      return tried.release;
    }
    if (tried === 'retry') {
      continue;
    }
    if (!queueing.said) {
      joinQueue(options, own, queueing, tried === 'yielded');
    }
    await wait(options.pollMs);
  }
}

/** Takes the lock, waiting for a holder to finish (`waiting` hears who, once), and returns the release and what the wait was. */
export async function take(
  options: TakeOptions,
): Promise<{ release: () => Promise<void>; waited: Waited }> {
  const { lock, who } = options;
  mkdirSync(path.dirname(lock), { recursive: true });
  const name = /^(\S+)/.exec(who)?.[1];
  const own = name ? `${name}.${process.pid}` : '';
  const started = Date.now();
  const queueing: Queueing = {
    waited: { waitedMs: 0, position: 0, holder: '' },
    said: false,
    waiter: '',
  };
  try {
    const release = await takeLoop(options, own, queueing);
    if (queueing.said) {
      queueing.waited.waitedMs = Date.now() - started;
    }
    return { release, waited: queueing.waited };
  } finally {
    if (queueing.waiter) {
      rmSync(queueing.waiter, { force: true });
      try {
        rmdirSync(path.dirname(queueing.waiter)); // only when it is empty: the last waiter out leaves nothing behind
      } catch {
        // others wait too
      }
    }
  }
}
