import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock } from '@once-upon-a-diff/test-kit/wait';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { BoardCache } from '../src/board/cache.ts';

/** A cache whose builds each wait for the test to release them, counting how many ran at once. */
function slowCache(now: () => Date) {
  const releases: Array<() => void> = [];
  const state = { started: 0, running: 0, maxRunning: 0 };
  const cache = new BoardCache({
    build: () => {
      const nth = ++state.started;
      state.maxRunning = Math.max(state.maxRunning, ++state.running);
      return new Promise<BoardData>((resolve) => {
        releases.push(() => {
          state.running -= 1;
          resolve({ n: nth } as unknown as BoardData);
        });
      });
    },
    beforeBuild: () => undefined,
    now,
    staleMs: () => Infinity,
  });
  return { cache, releases, state };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test('a background invalidate during a slow build still answers a poll with the last board; fresh waits; one build', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  const { cache, releases, state } = slowCache(() => new Date(clock.now()));
  const first = cache.snapshot();
  releases[0]!();
  assert.deepEqual(await first, { n: 1 });

  cache.invalidateBackground();
  clock.tick(10_000);
  // a poll answers at once with the last board, marked stale, and starts the one rebuild
  const polled = await cache.poll();
  assert.deepEqual(polled.data, { n: 1 });
  assert.equal(polled.staleForMs, 10_000);
  assert.equal(state.started, 2);

  // a second invalidate and more polls during the slow build: still the last board, still one build
  cache.invalidateBackground();
  const again = await cache.poll();
  assert.deepEqual(again.data, { n: 1 });
  assert.equal(state.maxRunning, 1);

  // a caller that needs fresh waits for the rebuild
  let fresh: BoardData | null = null;
  const waiting = cache.rebuild().then((data) => {
    fresh = data;
  });
  await flush();
  assert.equal(fresh, null);
  releases[1]!(); // the build that predates the second invalidate: waited out, not used
  await flush();
  assert.equal(fresh, null);
  releases[2]!();
  await waiting;
  assert.deepEqual(fresh, { n: 3 });
  assert.equal(state.maxRunning, 1);
});

test('a click invalidation makes the next poll wait for the new board; a background one serves the old at once', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  const { cache, releases } = slowCache(() => new Date(clock.now()));
  const first = cache.snapshot();
  releases[0]!();
  assert.deepEqual(await first, { n: 1 });

  cache.invalidateBackground();
  clock.tick(10_000);
  assert.deepEqual((await cache.poll()).data, { n: 1 });
  releases[1]!(); // build 2 started by that poll lands
  await flush();

  cache.invalidate(); // a click
  clock.tick(10_000);
  let got: BoardData | null = null;
  const polled = cache.poll().then((result) => {
    got = result.data;
  });
  await flush();
  assert.equal(got, null, 'the poll after a click waits');
  releases[2]!();
  await polled;
  assert.deepEqual(got, { n: 3 });
});

test('a build that lands after a hard invalidate still replaces the last board, so repeated invalidates cannot freeze it', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  const { cache, releases } = slowCache(() => new Date(clock.now()));
  const first = cache.snapshot();
  releases[0]!();
  await first;

  cache.invalidateBackground();
  clock.tick(10_000);
  await cache.poll(); // starts build 2
  cache.invalidateBackground(); // outdates it mid-flight
  releases[1]!();
  await flush();
  clock.tick(1_000);
  const next = await cache.poll();
  assert.deepEqual(next.data, { n: 2 }, 'the outdated build is newer than the last board');
  assert.ok(next.staleForMs > 0, 'served as stale, not as fresh cache');
});
