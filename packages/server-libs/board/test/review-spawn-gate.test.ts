import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { git } from '@once-upon-a-diff/test-kit/git';
import { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import { localEntries } from '@once-upon-a-diff/core/features/review/story-lists';
import { isLapsed, readApproval } from '@once-upon-a-diff/stories/story-state';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import type { RequestedPr } from '@once-upon-a-diff/core/features/review/github-checks';
import { checkoutOf, localStory, reviewedBy } from '@once-upon-a-diff/state/test/board-fixtures';
import { SpawnGate } from '../src/spawn-gate.ts';

/*
 * The review watcher's forks start through the board's SpawnGate when the bridge gives it one: the gh asks through the slow
 * gate, the local git forks (rev-parse of an approved story's ref, the default-branch chain) through the quick one. A real
 * gate whose one slot a held start occupies stands for a bridge under load: nothing starts until the slot is released.
 * Pure but for the temp git repos the local forks read; the gate is the board's own.
 */

/** Fills the gate's one slot until `release()`, and waits until it is held. */
async function occupy(gate: SpawnGate) {
  let release = () => {};
  let held = false;
  void gate.run(
    () =>
      new Promise<void>((resolve) => {
        held = true;
        release = resolve;
      }),
  );
  await waitFor(() => held, { label: 'the gate slot is held', timeoutMs: 3000 });
  return () => release();
}

/** Lets the event loop turn a few times, so a start that was going to happen has. */
async function turns(count = 5) {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const noCheck = async () => ({ merged: false, why: null });

test('gh asks (requested, a PR, a branch) wait for a slow slot before they start', async () => {
  const stories = new StoryStore({ home: tmp('review-gate-slow') });
  const asked = { requested: 0, pr: 0, branch: 0 };
  const slowGate = new SpawnGate(1);
  const release = await occupy(slowGate);
  const review = new AutoReview(
    stories,
    async () => {
      asked.pr++;
      return { merged: false, why: null };
    },
    {
      slowGate,
      checkRequested: async () => {
        asked.requested++;
        return [];
      },
      checkBranch: async () => {
        asked.branch++;
        return null;
      },
    },
  );
  const now = Date.now();
  review.kickRequested(now);
  review.kickInfo('acme/widgets', 1, now);
  review.kickBranch('acme/widgets', 'feat/x', tmp('review-gate-checkout'), now);
  await turns();
  assert.deepEqual(asked, { requested: 0, pr: 0, branch: 0 }, 'nothing started with the slot full');
  release();
  await review.idle();
  await waitFor(() => asked.requested && asked.pr && asked.branch, {
    label: 'the three asks start once the slot is free',
    timeoutMs: 3000,
  });
  assert.deepEqual(asked, { requested: 1, pr: 1, branch: 1 });
});

test('a queued ask is not asked again past the cache window, so its answer lands and the queue does not grow', async () => {
  const stories = new StoryStore({ home: tmp('review-gate-pending') });
  const asked = { requested: 0, pr: 0 };
  const info = { number: 7, title: 'queued PR' } as unknown as PrInfo;
  const slowGate = new SpawnGate(1);
  const release = await occupy(slowGate);
  const review = new AutoReview(
    stories,
    async () => {
      asked.pr++;
      return { merged: false, why: null, info };
    },
    {
      slowGate,
      cacheMs: 1000,
      checkRequested: async () => {
        asked.requested++;
        return [{ repo: 'acme/widgets', number: 7 } as unknown as RequestedPr];
      },
    },
  );
  const start = Date.now();
  for (let window = 0; window < 4; window++) {
    // each pass is later than the cache window: the slot is still held, so the first ask is still queued
    review.kickRequested(start + window * 2000);
    review.kickInfo('acme/widgets', 7, start + window * 2000);
  }
  await turns();
  assert.deepEqual(asked, { requested: 0, pr: 0 }, 'nothing ran with the slot held');
  release();
  await review.idle();
  assert.deepEqual(asked, { requested: 1, pr: 1 }, 'one ask per key, not one per window');
  assert.equal(review.info('acme/widgets', 7)?.title, 'queued PR', 'the queued ask answered');
  assert.equal(review.requested().length, 1);
});

test('with no gate given the asks start at once, as before', async () => {
  const stories = new StoryStore({ home: tmp('review-gate-none') });
  let requested = 0;
  const review = new AutoReview(stories, noCheck, {
    checkRequested: async () => {
      requested++;
      return [];
    },
  });
  review.kickRequested(Date.now());
  assert.equal(requested, 1, 'started in the same turn');
  await review.idle();
});

test('an approved story whose branch moved keeps its approval until the quick gate lets rev-parse start', async () => {
  const home = tmp('review-gate-approval');
  const checkout = checkoutOf('widgets', 'feat/told');
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'first');
  const approvedHead = git(checkout, 'rev-parse', 'HEAD').trim();
  localStory(
    home,
    'local-told',
    checkout,
    'feat/told',
    { head_oid: approvedHead, built_at: new Date(Date.now() - 60000).toISOString() },
    {
      'review.json': {
        approval: { at: new Date().toISOString(), head_oid: approvedHead, base_oid: null },
      },
    },
  );
  const stories = new StoryStore({ home });
  // listed while the branch is at the approved head, as a build that has not seen the move yet; then a fix round amends it
  const now = Date.now();
  const entries = localEntries(stories, { now });
  assert.ok(entries[0]?.approval, 'the approval counts at listing time');
  git(checkout, 'commit', '-q', '--allow-empty', '--amend', '-m', 'first, fixed');
  const gate = new SpawnGate(1);
  const release = await occupy(gate);
  const review = new AutoReview(stories, noCheck, { gate, checkBranch: async () => null });
  review.kickLocal(entries, now);
  await turns();
  assert.ok(!isLapsed(readApproval(stories, 'local-told')), 'untouched with the slot full');
  release();
  await review.idle();
  assert.ok(isLapsed(readApproval(stories, 'local-told')), 'lapsed once the slot freed');
});

test('a head in the default branch is marked delivered only once the quick gate lets the chain start', async () => {
  const home = tmp('review-gate-delivered');
  const repo = tmp('review-gate-delivered-repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'merged work');
  const merged = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'update-ref', 'refs/remotes/origin/main', merged);
  localStory(home, 'local-in', repo, 'main', {
    base_oid: base,
    head_oid: merged,
    built_at: new Date(Date.now() - 1000).toISOString(),
  });
  const stories = new StoryStore({ home });
  const gate = new SpawnGate(1);
  const release = await occupy(gate);
  const review = new AutoReview(stories, noCheck, { gate, checkBranch: async () => null });
  const now = Date.now();
  review.kickLocal(localEntries(stories, { now }), now);
  await turns();
  assert.equal(reviewedBy(home, 'local-in'), null, 'not asked with the slot full');
  release();
  await review.idle();
  assert.equal(reviewedBy(home, 'local-in'), 'delivered');
});
