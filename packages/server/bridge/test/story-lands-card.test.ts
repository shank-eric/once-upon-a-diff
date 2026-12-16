/** A merged story lands its stored (non-listed) card at the PR merged_at; a PR closed with its branch deleted drops it at closed_at; a listed card is MergeLander's. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmp } from './helpers.ts';
import { ensureCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { InboxStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { PrFacts } from '@once-upon-a-diff/core/features/review/github-checks';

const REPO = 'acme/widgets';
const MERGED_AT = new Date(Date.now() - 40 * 60000).toISOString();

const story: InboxStory = {
  id: 'pr-7',
  repo: REPO,
  number: 7,
  title: 'PR 7',
  branch: 'feat-a',
  url: `https://github.com/${REPO}/pull/7`,
  built_at: new Date(0).toISOString(),
  seen_at: null,
  reviewed_at: null,
  reviewed_by: null,
};

const info = { number: 7, state: 'merged', merged_at: MERGED_AT } as PrInfo;

async function kickWith(
  facts: PrFacts,
  setup: (store: BacklogStore) => string,
  told: (id: string) => InboxStory = () => story,
) {
  const home = tmp('story-lands-home');
  const store = new BacklogStore(home);
  const id = setup(store);
  const review = new AutoReview(new StoryStore({ home }), async () => facts, {
    cacheMs: 1000,
    home,
  });
  review.kick([told(id)], 1000);
  await review.idle();
  review.kick([told(id)], 5000);
  await review.idle();
  return { store, card: store.items().find((one) => one.id === id)! };
}

const storedCard = (store: BacklogStore) =>
  ensureCard(store, { source: 'pr', title: 'PR 7', repo: REPO, pr: 7, story: 'pr-7' }).item.id;

test('a merged story lands its stored card at the PR merged_at, and a second kick writes nothing', async () => {
  const { store, card } = await kickWith({ merged: true, why: null, info }, storedCard);
  assert.equal(card.landed_at, MERGED_AT);
  const dones = readFileSync(store.file, 'utf8')
    .split('\n')
    .filter((line) => line.includes('"op":"done"'));
  assert.equal(dones.length, 1);
});

test('a listed card on the PR is left to MergeLander', async () => {
  const { card } = await kickWith({ merged: true, why: null, info }, (store) => {
    const listed = store.add({ title: 'listed', repo: REPO, branch: 'feat-a' });
    return store.link(listed.id, { pr: 7 }).id;
  });
  assert.equal(card.landed_at, null);
});

test('a PR closed with its branch deleted drops its stored card at closed_at, a held one too', async () => {
  const closedAt = new Date(Date.now() - 30 * 60000).toISOString();
  const facts = { merged: false, abandoned: true, closed_at: closedAt, why: null, info };
  const { card } = await kickWith(facts, storedCard);
  assert.equal(card.state, 'dropped');
  assert.equal(card.dropped_at, closedAt);
  assert.equal(card.landed_at, null);
  const held = await kickWith(facts, (store) => {
    const id = storedCard(store);
    store.hold(id, true);
    return id;
  });
  assert.equal(held.card.state, 'dropped');
  assert.equal(held.card.hold, false);
});

for (const recordedFirst of [true, false]) {
  test(`a merge lands the card the story recorded, though another PR card holds the number (${recordedFirst ? 'recorded' : 'PR'} card stored first)`, async () => {
    const ids = { recorded: '', other: '' };
    const makeRecorded = (store: BacklogStore) => {
      ids.recorded = store.add({
        title: 'A',
        repo: REPO,
        branch: 'feat-b',
        pr: 7,
        source: 'story',
      }).id;
    };
    const makeOther = (store: BacklogStore) => {
      ids.other = store.add({ title: 'PR 7', repo: REPO, pr: 7, story: 'pr-7', source: 'pr' }).id;
    };
    const { store } = await kickWith(
      { merged: true, why: null, info },
      (store) => {
        (recordedFirst ? [makeRecorded, makeOther] : [makeOther, makeRecorded]).forEach((make) =>
          make(store),
        );
        return ids.recorded;
      },
      () => ({ ...story, card: ids.recorded }),
    );
    const firstDone = readFileSync(store.file, 'utf8')
      .split('\n')
      .find((line) => line.includes('"op":"done"'));
    assert.ok(firstDone?.includes(ids.recorded), 'the first kick lands the recorded card');
    assert.equal(store.items().find((one) => one.id === ids.recorded)?.landed_at, MERGED_AT);
  });
}
