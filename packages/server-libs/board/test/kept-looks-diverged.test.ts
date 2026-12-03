import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeptLooks, type LooksHost } from '../src/kept-looks.ts';
import { AHEAD_MS } from '../src/board/constants.ts';
import { tmp } from '@once-upon-a-diff/test-kit/files';

/*
 * The re-look of a rewritten (diverged) branch: while the new answer is on its way, and when it fails, the card keeps its
 * rewritten mark, and an unchanged answer drops no kept snapshot. Pure KeptLooks with a stubbed aheadOf and a stubbed clock.
 */

test('a due re-look keeps the rewritten mark until its answer, a failed look keeps it, and the same answer drops nothing', async (testContext) => {
  let now = 1_000_000;
  testContext.mock.method(Date, 'now', () => now);
  const answers: (number | 'diverged' | null)[] = ['diverged', 'diverged', null];
  let invalidated = 0;
  const host = {
    home: tmp('kept-diverged'),
    options: { aheadOf: async () => answers.shift() ?? null },
    invalidate: () => undefined,
    invalidateSoft: () => {
      invalidated += 1;
    },
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  const found = { story: 'local-x', checkout: '/c', count: 1 };
  const ask = () => looks.lookups.aheadFor(found, 'feature');

  ask();
  await looks.idle();
  assert.deepEqual(ask(), { count: 1, story: 'local-x', diverged: true });
  const afterFirst = invalidated;

  now += AHEAD_MS; // due again: the placeholder reads at once, before the look answers
  assert.equal(ask()?.diverged, true, 'still rewritten while the look is out');
  await looks.idle();
  assert.equal(invalidated, afterFirst, 'the same answer drops no snapshot');

  now += AHEAD_MS; // a failed look (null) keeps what was kept
  ask();
  await looks.idle();
  assert.equal(ask()?.diverged, true, 'a failed look keeps the mark');
});
