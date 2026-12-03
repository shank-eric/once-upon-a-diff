/** withHeavyLock: the lock (a lane's own) is held while the function runs, freed after it returns or throws, and a second caller waits for the first. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { withHeavyLock } from '../src/heavy-lock/index.ts';

const env = () => ({
  ONCE_UPON_HEAVY_LOCK: path.join(tmp('with-lock'), 'heavy-run.lock'),
  ONCE_UPON_HEAVY_POLL: '0.05',
});

test('holds the lane while fn runs and frees it after, even when fn throws', async () => {
  const e = env();
  const lane = `${e.ONCE_UPON_HEAVY_LOCK}-browser`;
  const value = await withHeavyLock(
    'a',
    'browser',
    async () => {
      assert.ok(existsSync(lane));
      assert.equal(existsSync(e.ONCE_UPON_HEAVY_LOCK), false, 'the main lock is not taken');
      return 7;
    },
    { env: e },
  );
  assert.equal(value, 7);
  assert.equal(existsSync(lane), false);
  await assert.rejects(
    withHeavyLock(
      'a',
      'browser',
      async () => {
        throw new Error('boom');
      },
      { env: e },
    ),
    /boom/,
  );
  assert.equal(existsSync(lane), false);
});

test('a second caller waits until the first is done', async () => {
  const e = env();
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const first = withHeavyLock(
    'first',
    undefined,
    async () => {
      order.push('first in');
      await gate;
      order.push('first out');
    },
    { env: e },
  );
  await waitFor(() => order.includes('first in'));
  const told: string[] = [];
  const second = withHeavyLock(
    'second',
    undefined,
    async () => {
      order.push('second in');
    },
    { say: (line) => told.push(line), env: e },
  );
  await waitFor(() => told.length > 0);
  assert.match(told[0], /waiting for first/);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first in', 'first out', 'second in']);
});
