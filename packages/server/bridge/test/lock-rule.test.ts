import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, mkdirSync, utimesSync } from 'node:fs';
import './helpers.ts';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { LOCK_RULES } from '@once-upon-a-diff/adapters/stores/fs/lock-rule';
import { waitSeam, withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { runHeavy } from '@once-upon-a-diff/adapters/heavy-lock/run';
import { withUsageLock } from '@once-upon-a-diff/usage/adapters/usage-file';

// Each real taker is driven through its own entry (no numbers passed in), so a lock that stops using LOCK_RULES fails here.
type Name = keyof typeof LOCK_RULES;
interface Attempt {
  taken: boolean;
  settle: () => Promise<void>;
}

const ageOf = (folder: string, millis: number) => {
  const then = new Date(Date.now() - millis);
  utimesSync(folder, then, then);
};
const pause = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

const takers: Record<Name, (home: string) => { lock: string; attempt: () => Promise<Attempt> }> = {
  store(home) {
    const file = path.join(home, 'store.json');
    return {
      lock: `${file}.lock`,
      async attempt() {
        const limit = waitSeam.limitMs;
        waitSeam.limitMs = 300;
        try {
          withLock(file, () => {});
          return { taken: true, settle: async () => {} };
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, 'ELOCKBUSY');
          return { taken: false, settle: async () => {} };
        } finally {
          waitSeam.limitMs = limit;
        }
      },
    };
  },
  usage(home) {
    mkdirSync(path.join(home, 'usage'), { recursive: true });
    return {
      lock: path.join(home, 'usage', 'x.json.lock'),
      async attempt() {
        const started = Date.now();
        withUsageLock(home, 'x.json', () => {}); // runs unlocked when it gives up
        return { taken: Date.now() - started < LOCK_RULES.usage.waitMs, settle: async () => {} };
      },
    };
  },
  heavy(home) {
    const lock = path.join(home, 'heavy.lock');
    return {
      lock,
      async attempt() {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          ONCE_UPON_HEAVY_LOCK: lock,
          ONCE_UPON_HEAVY_POLL: '0.05',
        };
        delete env.ONCE_UPON_HEAVY_STALE_MS;
        const running = runHeavy('rule-test', ['true'], () => {}, { env });
        const outcome = await Promise.race([
          running.then(() => 'ran'),
          pause(500).then(() => 'waiting'),
        ]);
        return {
          taken: outcome === 'ran',
          settle: async () => {
            if (existsSync(lock)) {
              ageOf(lock, LOCK_RULES.heavy.staleMs + 1000); // still waiting: let it through
            }
            await running;
          },
        };
      },
    };
  },
};

for (const name of ['store', 'usage', 'heavy'] as const) {
  const rule = LOCK_RULES[name];
  test(`${name} lock, through its real taker: waits on a folder just under its stale limit, takes one just over`, async () => {
    const { lock, attempt } = takers[name](tmp('lock-rule'));
    mkdirSync(lock, { recursive: true });
    ageOf(lock, rule.staleMs - 2500); // the wait itself ages it, up to 1.5 s for usage
    const waitedOn = await attempt();
    assert.equal(waitedOn.taken, false, 'just under stale: waited on');
    await waitedOn.settle(); // lets a waiting heavy run through before the next look
    mkdirSync(lock, { recursive: true });
    ageOf(lock, rule.staleMs + 1000);
    const taken = await attempt();
    assert.equal(taken.taken, true, 'just over stale: taken over');
    await taken.settle();
  });
}
