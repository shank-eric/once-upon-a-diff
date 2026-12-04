/**
 * What a SIGTERM or SIGINT waits for before the bridge ends itself: the drains registered with `onUsageExit` (the board's
 * pending looks write), capped. In-process on `drainForExit`, the function the signal handler calls; the handler's real exit
 * is covered by bridge/test/usage-process.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drainForExit, onUsageExit } from '../src/capture.ts';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

test('exit drain: shutdown waits for a pending write, then goes on', async () => {
  let land = () => {};
  const pending = new Promise<void>((resolve) => {
    land = resolve;
  });
  const unhook = onUsageExit(() => pending);
  let done = false;
  const drained = drainForExit(10_000).then(() => {
    done = true;
  });
  await turn();
  assert.equal(done, false, 'still waiting while the write is pending');
  land();
  await drained;
  assert.equal(done, true);
  unhook();
});

test('exit drain: a write that never lands is cut off at the cap, and a failed one does not block', async () => {
  const unhookHung = onUsageExit(() => new Promise<void>(() => {}));
  await drainForExit(20);
  unhookHung();
  const unhookFailed = onUsageExit(() => Promise.reject(new Error('disk')));
  await drainForExit(10_000);
  unhookFailed();
});
