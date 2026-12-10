// applyKicks does not hold the loop for the kicks it starts: a stub that blocks as a fork does under load (no real spawn).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { applyKicks, type Kick } from '../src/facts.ts';
import type { KeptLooks } from '../src/kept-looks.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { WorktreeScanner } from '../src/worktrees/worktrees.ts';

const stubs = (started: string[], blockMs: number) => {
  const review = {
    kickInfo: (repo: string) => {
      const until = performance.now() + blockMs;
      while (performance.now() < until) {
        // a fork held the loop
      }
      started.push(repo);
    },
  } as unknown as PrWatcher;
  const looks = { track: () => undefined, lookups: {} } as unknown as KeptLooks;
  const scanner = { kick: () => undefined } as unknown as Pick<WorktreeScanner, 'kick'>;
  return { review, looks, scanner };
};
const infoKicks = (names: string[]): Kick[] =>
  names.map((repo) => ({ on: 'review', call: 'kickInfo', args: [repo, 1, 1] }));

test('applyKicks hands back after one slice of starts and the loop runs before the rest', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 30);
  const names = ['a', 'b', 'c', 'd', 'e'];
  let looped = false;
  const drained = applyKicks(infoKicks(names), { review, looks, scanner });
  setImmediate(() => {
    looped = started.length < names.length;
  });
  assert.ok(started.length < names.length, 'it returned before starting every kick');
  await drained;
  assert.ok(looped, 'the loop ran while kicks were still waiting');
  assert.deepEqual(started, names, 'every kick started, in order');
});

test('quick kicks all start before applyKicks returns', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 0);
  const drained = applyKicks(infoKicks(['a', 'b', 'c']), { review, looks, scanner });
  assert.deepEqual(started, ['a', 'b', 'c']);
  await drained;
});

test('a throwing kick is reported and later kicks still start', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 0);
  const real = (review.kickInfo as (r: string) => void).bind(review);
  (review as unknown as Record<string, unknown>).kickInfo = (repo: string) => {
    if (repo === 'b') {
      throw new Error('boom');
    }
    real(repo);
  };
  const drain = await applyKicks(infoKicks(['a', 'b', 'c']), { review, looks, scanner });
  assert.deepEqual(started, ['a', 'c']);
  assert.equal(drain.errors.length, 1);
});

test('busy time covers every slice, not just the first', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 30);
  const drain = await applyKicks(infoKicks(['a', 'b', 'c', 'd']), { review, looks, scanner });
  assert.ok(drain.busyMs >= 110, `busy ${drain.busyMs} covers all four 30 ms kicks`);
});

test('no kick starts once the board is closed', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 30);
  let closed = false;
  const drained = applyKicks(infoKicks(['a', 'b', 'c']), {
    review,
    looks,
    scanner,
    closed: () => closed,
  });
  closed = true;
  await drained;
  assert.deepEqual(started, ['a'], 'only the kick started before close ran');
});

test('a slice starts at most 5 kicks even when every kick is instant', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 0);
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const drained = applyKicks(infoKicks(names), { review, looks, scanner });
  assert.ok(started.length <= 5, 'a slice starts at most 5 kicks');
  assert.ok(started.length < names.length, 'the rest wait for the loop');
  const drain = await drained;
  assert.deepEqual(started, names, 'every kick still starts, in order');
  assert.equal(drain.started, names.length);
});

test('the drain names the slowest kick and its ms', async () => {
  const started: string[] = [];
  const { review, looks, scanner } = stubs(started, 0);
  const real = (review.kickInfo as (r: string) => void).bind(review);
  (review as unknown as Record<string, unknown>).kickInfo = (repo: string) => {
    if (repo === 'b') {
      const until = performance.now() + 25;
      while (performance.now() < until) {
        // the slow fork
      }
    }
    real(repo);
  };
  const drain = await applyKicks(infoKicks(['a', 'b', 'c']), { review, looks, scanner });
  assert.equal(drain.slowest?.name, 'review.kickInfo');
  assert.ok(
    (drain.slowest?.ms ?? 0) >= 25,
    `slowest ${drain.slowest?.ms} ms covers the 25 ms kick`,
  );
});

test('a drain with no kicks has no slowest', async () => {
  const { review, looks, scanner } = stubs([], 0);
  const drain = await applyKicks([], { review, looks, scanner });
  assert.equal(drain.slowest, null);
});
