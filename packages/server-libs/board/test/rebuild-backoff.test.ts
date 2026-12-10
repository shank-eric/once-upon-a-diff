import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock } from '@once-upon-a-diff/test-kit/wait';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { BoardCache } from '../src/board/cache.ts';
import { CACHE_MS, MAX_REBUILD_BACKOFF_MS, REPO_WAIT_MS } from '../src/board/constants.ts';
import { KeptLooks, type LooksHost } from '../src/kept-looks.ts';

/*
 * The rebuild loop's brakes: a look that finds nothing new drops no board, and a background rebuild waits at least as long as
 * the last build ran (a click does not wait). Pure BoardCache and KeptLooks on a fake clock.
 */

/** A cache whose build takes `buildMs` of the fake clock and counts its runs. */
function timedCache(clock: ReturnType<typeof fakeClock>, buildMs: () => number) {
  const state = { started: 0 };
  const cache = new BoardCache({
    build: async () => {
      state.started += 1;
      clock.tick(buildMs());
      return { n: state.started } as unknown as BoardData;
    },
    beforeBuild: () => undefined,
    now: () => new Date(clock.now()),
    staleMs: () => Infinity,
  });
  return { cache, state };
}

test('after a slow build the next background rebuild waits by the build time; a click rebuilds at once', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  let buildMs = 10_000;
  const { cache, state } = timedCache(clock, () => buildMs);
  await cache.snapshot();
  assert.equal(state.started, 1);

  cache.invalidateSoft();
  clock.tick(CACHE_MS + 1); // past the plain window, inside the 10 s the build took
  assert.deepEqual((await cache.poll()).data, { n: 1 });
  assert.equal(state.started, 1, 'a poll inside the backoff starts no build');

  clock.tick(10_000);
  buildMs = 100;
  await cache.poll(); // answers stale and builds behind it
  await cache.settled();
  assert.equal(state.started, 2, 'past the backoff the rebuild runs');

  // a fast build backs off only the plain window
  cache.invalidateSoft();
  clock.tick(CACHE_MS + 1);
  await cache.poll();
  await cache.settled();
  assert.equal(state.started, 3);

  // a click rebuilds at once, however slow the last build was
  buildMs = 10_000;
  cache.invalidate();
  assert.deepEqual((await cache.poll()).data, { n: 4 });
  cache.invalidate(); // after that slow build too
  assert.deepEqual((await cache.poll()).data, { n: 5 });
});

test('a hard change rebuilds at the next poll, even after a soft look, and an expired board backs off too', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  const { cache, state } = timedCache(clock, () => 10_000);
  await cache.snapshot();

  // finding 2: a board that merely expired does not rebuild on every poll
  clock.tick(CACHE_MS + 1);
  assert.deepEqual((await cache.poll()).data, { n: 1 });
  assert.equal(state.started, 1, 'an expired board inside the backoff starts no build');

  // a hard change alone rebuilds on the next poll
  cache.invalidateBackground();
  await cache.poll();
  await cache.settled();
  assert.equal(state.started, 2, 'a hard change rebuilds at once');

  // finding 1: a soft look landing after a hard change does not undo it
  cache.invalidateBackground();
  cache.invalidateSoft();
  clock.tick(CACHE_MS + 1);
  await cache.poll();
  await cache.settled();
  assert.equal(state.started, 3, 'a soft look after a hard change still rebuilds at once');
});

test('the backoff is capped at MAX_REBUILD_BACKOFF_MS', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  const { cache, state } = timedCache(clock, () => MAX_REBUILD_BACKOFF_MS * 4);
  await cache.snapshot();
  cache.invalidateSoft();
  clock.tick(MAX_REBUILD_BACKOFF_MS - 1);
  await cache.poll();
  assert.equal(state.started, 1, 'inside the cap no build starts');
  clock.tick(2);
  await cache.poll();
  await cache.settled();
  assert.equal(state.started, 2, 'past the cap the rebuild runs, however slow the last build was');
});

test('a late repo answer equal to the known one drops no board; a new one does', async (ctx) => {
  const clock = fakeClock(ctx, 1_000_000);
  let answer: string | null = null;
  let invalidated = 0;
  const host = {
    home: tmp('rebuild-backoff'),
    options: {
      repoOf: (): Promise<string | null> =>
        new Promise((resolve) => {
          setTimeout(() => resolve(answer), REPO_WAIT_MS + 1);
        }),
    },
    invalidate: () => undefined,
    invalidateSoft: () => {
      invalidated += 1;
    },
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  const ask = async () => {
    const asked = looks.lookups.repoOf('/nowhere');
    clock.tick(REPO_WAIT_MS);
    await asked;
    clock.tick(2);
    await looks.idle();
  };
  await ask();
  assert.equal(invalidated, 0, 'null after a null known answer is no news');
  answer = 'acme/widgets';
  await ask();
  assert.equal(invalidated, 1, 'a different answer drops the board');
});
