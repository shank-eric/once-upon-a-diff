// kickLocal is one kick per story, so applyKicks's slices of starts cut a long list (one kick for all of them never was):
// pure, the review is a stub that blocks as a fork does under load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { ReviewFacts, applyKicks, type Kick } from '../src/facts.ts';
import type { ReviewSnapshot } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { KeptLooks } from '../src/kept-looks.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';

const COUNT = 12;
const SLICE = 5;
const entries = Array.from(
  { length: COUNT },
  (_, i) => ({ story: { id: `local-${i}` } }) as LocalEntry,
);

test('kickLocal writes one kick per story, in order, with the same time', () => {
  const kicks: Kick[] = [];
  new ReviewFacts({} as ReviewSnapshot, kicks).kickLocal(entries, 7);
  assert.equal(kicks.length, COUNT);
  for (const [i, kick] of kicks.entries()) {
    assert.equal(kick.call, 'kickLocal');
    const [list, now] = kick.args as [LocalEntry[], number];
    assert.equal(list.length, 1, 'one story in each');
    assert.equal(list[0]?.story.id, `local-${i}`);
    assert.equal(now, 7);
  }
  const none: Kick[] = [];
  new ReviewFacts({} as ReviewSnapshot, none).kickLocal([], 7);
  assert.equal(none.length, 0);
});

test('a long list of local stories is started in slices, the loop turning between them', async () => {
  const kicks: Kick[] = [];
  new ReviewFacts({} as ReviewSnapshot, kicks).kickLocal(entries, 1);
  const started: string[] = [];
  const review = {
    kickLocal: (list: LocalEntry[]) => {
      const until = performance.now() + 30;
      while (performance.now() < until) {
        // a fork held the loop
      }
      started.push(...list.map((entry) => entry.story.id));
    },
  } as unknown as PrWatcher;
  const looks = { track: () => undefined, lookups: {} } as unknown as KeptLooks;
  const scanner = { kick: () => undefined } as unknown as Pick<WorktreeScanner, 'kick'>;
  let ticks = 0;
  let probing = true;
  const probe = () => {
    ticks++;
    if (probing) {
      setImmediate(probe);
    }
  };
  setImmediate(probe);
  const drained = applyKicks(kicks, { review, looks, scanner });
  assert.ok(started.length < COUNT, 'it returned before starting every story');
  await drained;
  probing = false;
  assert.ok(ticks >= Math.ceil(COUNT / SLICE) - 1, `the loop turned between slices (${ticks})`);
  assert.deepEqual(
    started,
    entries.map((entry) => entry.story.id),
    'every story started, in order',
  );
});
