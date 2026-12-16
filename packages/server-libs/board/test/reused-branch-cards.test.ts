import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { CardKeeper } from '@once-upon-a-diff/core/features/cards/card-keeper';
import { Board, noPrWatcher } from '../src/index.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { registrySource } from '../src/sessions/sources.ts';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { fakeWatcher, prInfo } from './board-fixtures.ts';

const MINUTE = 60 * 1000;
const REPO = 'acme/widgets';
const BRANCH = 'feat/again';
const approval = (time: number) => ({
  'review.json': {
    approval: { at: new Date(time).toISOString(), head_oid: 'a'.repeat(40), base_oid: null },
  },
});

/**
 * Card A landed on a branch and card B is open on the same branch, attached to it. A's story was told and approved `toldAgo`
 * minutes before the landing; the board is read `readAt` minutes after it.
 */
async function reusedBranch(opts: {
  readAt: number;
  openStory: boolean;
  pr?: boolean;
  prStory?: boolean;
}) {
  const home = tmp('board-reused-cards');
  const checkout = checkoutOf('widgets', BRANCH);
  const store = new BacklogStore(home);
  const base = Date.now();
  const landed = store.add({ title: 'First', repo: REPO, branch: BRANCH });
  store.start(landed.id, { branch: BRANCH });
  store.link(landed.id, { story: 'local-first' });
  store.done(landed.id, { sha: 'abc1234', by: 'test' });
  localStory(
    home,
    'local-first',
    checkout,
    BRANCH,
    {
      card: landed.id,
      built_at: new Date(base - 20 * MINUTE).toISOString(),
      head_oid: 'a'.repeat(40),
    },
    approval(base - 15 * MINUTE),
  );
  const open = store.add({ title: 'Second', repo: REPO });
  store.attach(open.id, { repo: REPO, branch: BRANCH });
  if (opts.openStory) {
    store.link(open.id, { story: 'local-second' });
    localStory(home, 'local-second', checkout, BRANCH, { card: open.id });
  }
  if (opts.pr) {
    store.link(open.id, { pr: 7 });
  }
  if (opts.prStory) {
    writeJson(path.join(home, 'pr-story-7', 'meta.json'), {
      kind: 'github',
      repo: REPO,
      number: 7,
      pr_title: 'PR 7',
      head_ref: BRANCH,
      card: open.id,
    });
    writeJson(path.join(home, 'pr-story-7', 'chapters.json'), { title: 'PR 7', chapters: [] });
    indexStory(home, 'pr-story-7', path.join(home, 'pr-story-7'));
  }
  const { watcher } = fakeWatcher(
    opts.pr ? [prInfo(7, { branch: BRANCH })] : [],
    opts.pr ? { [`${REPO}@${BRANCH}`]: { number: 7, state: 'open', merged_at: null } } : {},
  );
  const board = new Board(
    home,
    new StoryStore({ home }),
    opts.pr ? watcher : noPrWatcher,
    new Builds(home),
    { source: registrySource, now: () => new Date(base + opts.readAt * MINUTE) },
  );
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  return { cards, landed, open, store };
}

/** Each card as `story:column:ids of the stored cards it carries`, and the cards that carry none of the two stored cards left out. */
const summary = (cards: Awaited<ReturnType<typeof reusedBranch>>['cards']) =>
  cards.map(
    (card) =>
      `${card.story?.id ?? '-'}:${card.column}:${[card.backlog?.id, ...(card.from_backlog ?? []).map((one) => one.id)].filter(Boolean).join('+')}`,
  );

test('S2: a reused branch with a landed card and an attached open card shows each once, the landed one Done with its own story', async () => {
  const { cards, landed, open } = await reusedBranch({ readAt: 12, openStory: true });
  assert.deepEqual(summary(cards).sort(), [
    `local-first:done:${landed.id}`,
    `local-second:ready:${open.id}`,
  ]);
});

test('S9: the landed card’s story stays off the board when the card landed days ago, and the open card shows once with its own story', async () => {
  const { cards, open } = await reusedBranch({ readAt: 9 * 24 * 60, openStory: true });
  assert.deepEqual(summary(cards), [`local-second:ready:${open.id}`]);
});

test('S3: with an open PR on the reused branch the landed card’s story is not a second card for the PR', async () => {
  const { cards, landed, open } = await reusedBranch({ readAt: 12, openStory: true, pr: true });
  assert.deepEqual(summary(cards).sort(), [
    `local-first:done:${landed.id}`,
    `local-second:pr_open:${open.id}`,
  ]);
});

test('S1: an open card attached to a reused branch is its own card, not only listed inside the landed card’s Done card', async () => {
  const { cards, landed, open } = await reusedBranch({ readAt: 12, openStory: false });
  assert.deepEqual(summary(cards).sort(), [
    `-:backlog:${open.id}`,
    `local-first:done:${landed.id}`,
  ]);
});

test('S11: a landed card’s story is not put on a work whose PR is another card’s, when the PR’s story recorded the other card', async () => {
  const { cards, landed, open } = await reusedBranch({
    readAt: 12,
    openStory: false,
    pr: true,
    prStory: true,
  });
  assert.deepEqual(summary(cards).sort(), [
    `local-first:done:${landed.id}`,
    `pr-story-7:pr_open:${open.id}`,
  ]);
});

const DAY = 24 * 60 * MINUTE;

async function cardsOf(home: string, keeper?: CardKeeper) {
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
    ...(keeper ? { keeper } : {}),
  });
  return (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
}

test('a story no card records is not shown when a dropped or landed card names it in its slot', async () => {
  const home = tmp('board-slot-names-story');
  const checkout = checkoutOf('widgets', 'main');
  const store = new BacklogStore(home);
  for (const [id, branch] of [
    ['local-dropped', 'feat/a'],
    ['local-landed', 'feat/b'],
  ]) {
    const card = store.add({ title: id, repo: REPO, branch });
    store.link(card.id, { story: id });
    if (id === 'local-dropped') {
      store.drop(card.id, 'test');
    } else {
      store.done(card.id, { sha: 'abc1234', by: 'test' });
    }
    localStory(home, id, checkout, branch, {
      built_at: new Date(Date.now() - 20 * DAY).toISOString(),
    });
  }
  localStory(home, 'local-free', checkout, 'feat/c');
  const stories = (await cardsOf(home)).flatMap((card) => (card.story ? [card.story.id] : []));
  assert.deepEqual(stories, ['local-free']);
});

test('an old approved story whose cards are all in the archive gives no card on the board and none from the keeper', async () => {
  const home = tmp('board-archived-cards');
  const checkout = checkoutOf('widgets', 'main');
  const approved = approval(Date.now() - 16 * DAY);
  const told = {
    built_at: new Date(Date.now() - 20 * DAY).toISOString(),
    head_oid: 'a'.repeat(40),
  };
  localStory(
    home,
    'local-archived-card',
    checkout,
    'feat/a',
    { ...told, card: 'bl_archived0001' },
    approved,
  );
  localStory(home, 'local-no-card', checkout, 'feat/b', told, approved);
  const keeper = new CardKeeper(home, () => undefined);
  assert.deepEqual(await cardsOf(home, keeper), []);
  assert.deepEqual(new BacklogStore(home).items(), []);
});
