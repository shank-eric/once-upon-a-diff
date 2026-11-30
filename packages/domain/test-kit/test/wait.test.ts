import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock, waitFor, waitForLine } from '@once-upon-a-diff/test-kit/wait';

test('waitFor resolves with the first truthy value and waitForLine with the matching line', async () => {
  let calls = 0;
  assert.equal(await waitFor(() => (++calls >= 3 ? 'ok' : '')), 'ok');
  let log = 'starting\n';
  setTimeout(() => (log += 'waiting for holder\n'), 30);
  assert.equal(await waitForLine(() => log, /^waiting for/), 'waiting for holder');
});

test('waitFor fails naming what it waited for', async () => {
  await assert.rejects(
    waitFor(() => false, { timeoutMs: 40, label: 'the lock' }),
    /waiting for the lock/,
  );
});

test('fakeClock freezes Date and moves it only on tick', (ctx) => {
  const clock = fakeClock(ctx, 1000);
  assert.equal(clock.now(), 1000);
  let fired = false;
  setTimeout(() => (fired = true), 500);
  clock.tick(499);
  assert.equal(fired, false);
  clock.tick(1);
  assert.equal(fired, true);
  assert.equal(clock.now(), 1500);
});

test('waitFor still times out under fakeClock', async (ctx) => {
  fakeClock(ctx, 0);
  await assert.rejects(
    waitFor(() => false, { timeoutMs: 50, label: 'never' }),
    /waiting for never/,
  );
});

test('a test that leaves fakeClock on without restore()', (ctx) => {
  fakeClock(ctx, 5);
  assert.equal(Date.now(), 5);
});

test('fakeClock was restored when that test ended, so the next one can start its own', (ctx) => {
  assert.notEqual(Date.now(), 5);
  assert.equal(fakeClock(ctx, 7).now(), 7);
});
