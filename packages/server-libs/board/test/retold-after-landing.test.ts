// A story told again after its card landed stays on the board on its new open card, however long ago the card landed; a story named
// by an open card's slot shows on that card; two open cards on one branch stay one card. The retell goes through cardForTold and
// recordStoryCard, the code `once-upon local` runs.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { Board, noPrWatcher } from '../src/index.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { registrySource } from '../src/sessions/sources.ts';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { registerRuns } from '@once-upon-a-diff/state/test/helpers';
import { cardForTold, recordStoryCard } from '@once-upon-a-diff/core/features/cards/story-card';

const HOUR = 60 * 60 * 1000;
const REPO = 'acme/widgets';
const BRANCH = 'feat/again';
const OLD_HEAD = 'a'.repeat(40);
const NEW_HEAD = 'b'.repeat(40);
const real = Date.now();
const ago = (hours: number) => new Date(real - hours * HOUR).toISOString();
const approval = (time: string, head: string) => ({
  'review.json': { approval: { at: time, head_oid: head, base_oid: null } },
});

function world(branch = BRANCH) {
  const home = tmp('board-retold');
  return { home, branch, checkout: checkoutOf('widgets', branch), store: new BacklogStore(home) };
}
type World = ReturnType<typeof world>;

function landedCard(
  scene: World,
  { hours, dropped = false }: { hours: number; dropped?: boolean },
) {
  const card = scene.store.add({ title: 'A', repo: REPO, branch: scene.branch });
  scene.store.start(card.id, { branch: scene.branch, repo: REPO });
  scene.store.link(card.id, { story: 'story-a' });
  localStory(
    scene.home,
    'story-a',
    scene.checkout,
    scene.branch,
    { card: card.id, built_at: ago(hours + 2), head_oid: OLD_HEAD },
    approval(ago(hours + 1), OLD_HEAD),
  );
  if (dropped) {
    scene.store.drop(card.id, 'test');
  } else {
    scene.store.done(card.id, { sha: 'abc1234', by: 'test', mergedAt: ago(hours) });
  }
  return card;
}

/** What `once-upon local` writes: the story told again, then the card it names. */
function tellAgain(
  scene: World,
  card: { id: string },
  {
    id = 'story-a',
    named = null,
    approve = false,
  }: { id?: string; named?: string | null; approve?: boolean } = {},
) {
  const recorded = id === 'story-a' ? card.id : null;
  localStory(
    scene.home,
    id,
    scene.checkout,
    scene.branch,
    {
      ...(recorded ? { card: recorded } : {}),
      built_at: new Date(real).toISOString(),
      head_oid: NEW_HEAD,
    },
    approve ? approval(new Date(real + 1000).toISOString(), NEW_HEAD) : {},
  );
  const told = { id, title: 'Retold', repo: REPO, branch: scene.branch, recorded };
  const chosen = cardForTold(scene.home, told, { card: named });
  if (chosen) {
    recordStoryCard(scene.home, { story: id, card: chosen, takeSlot: true });
  }
}

async function board(scene: World) {
  const instance = new Board(
    scene.home,
    new StoryStore({ home: scene.home }),
    noPrWatcher,
    new Builds(scene.home),
    {
      source: registrySource,
      now: () => new Date(real + 5000),
    },
  );
  return (await instance.snapshot()).lanes.flatMap((lane) => lane.cards);
}

const summary = (cards: Awaited<ReturnType<typeof board>>) =>
  cards.map(
    (card) =>
      `${card.story?.id ?? '-'}:${card.column}:${[card.backlog?.id, ...(card.from_backlog ?? []).map((one) => one.id)].filter(Boolean).length}`,
  );

const storyColumns = (cards: Awaited<ReturnType<typeof board>>, only?: string) =>
  cards.flatMap((card) =>
    card.story && (!only || card.story.id === only) ? [`${card.story.id}:${card.column}`] : [],
  );

for (const hours of [0.2, 5]) {
  test(`a story told again ${hours} h after its card landed is Ready on its new open card, not Done or gone`, async () => {
    const scene = world();
    const landed = landedCard(scene, { hours });
    tellAgain(scene, landed);
    assert.deepEqual(storyColumns(await board(scene)), ['story-a:ready']);
  });

  test(`a story told again and approved ${hours} h after its card landed is Ready to ship`, async () => {
    const scene = world();
    const landed = landedCard(scene, { hours });
    tellAgain(scene, landed, { approve: true });
    assert.deepEqual(storyColumns(await board(scene)), ['story-a:ship']);
  });

  test(`a story told again ${hours} h after landing, with an open card already on the branch, shows on that card`, async () => {
    const scene = world();
    const landed = landedCard(scene, { hours });
    const open = scene.store.add({ title: 'B', repo: REPO, branch: scene.branch });
    scene.store.start(open.id, { branch: scene.branch, repo: REPO });
    tellAgain(scene, landed);
    assert.deepEqual(storyColumns(await board(scene)), ['story-a:ready']);
  });

  test(`a new story told ${hours} h after a card landed on the branch is Ready`, async () => {
    const scene = world();
    const landed = landedCard(scene, { hours });
    tellAgain(scene, landed, { id: 'story-b' });
    assert.deepEqual(storyColumns(await board(scene), 'story-b'), ['story-b:ready']);
  });

  test(`a story told for the landed card itself (--card) ${hours} h after landing is Ready, same story or a new one`, async () => {
    for (const id of ['story-a', 'story-b']) {
      const scene = world();
      const landed = landedCard(scene, { hours });
      tellAgain(scene, landed, { id, named: landed.id });
      assert.deepEqual(storyColumns(await board(scene), id), [`${id}:ready`]);
    }
  });

  test(`a story told again for a dropped card, ${hours} h after the drop, is Ready on a new card`, async () => {
    const scene = world();
    const dropped = landedCard(scene, { hours, dropped: true });
    tellAgain(scene, dropped);
    assert.deepEqual(storyColumns(await board(scene)), ['story-a:ready']);
  });
}

test('a story told with --card for a dropped card stays on that card and is not shown', async () => {
  const scene = world();
  const dropped = landedCard(scene, { hours: 5, dropped: true });
  tellAgain(scene, dropped, { id: 'story-b', named: dropped.id });
  assert.deepEqual(storyColumns(await board(scene)), []);
});

test('a story with no recorded card, named by an open card’s slot, is Ready on that card', async () => {
  const scene = world();
  const open = scene.store.add({ title: 'B', repo: REPO, branch: scene.branch });
  scene.store.start(open.id, { branch: scene.branch, repo: REPO });
  scene.store.link(open.id, { story: 'story-slot' });
  localStory(scene.home, 'story-slot', scene.checkout, scene.branch, {
    built_at: ago(1),
    head_oid: NEW_HEAD,
  });
  const cards = await board(scene);
  assert.deepEqual(storyColumns(cards), ['story-slot:ready']);
  assert.deepEqual(summary(cards), ['story-slot:ready:1']);
});

test('a story with no recorded card, named only by a closed card’s slot, is not shown', async () => {
  const scene = world();
  const card = scene.store.add({ title: 'C', repo: REPO, branch: scene.branch });
  scene.store.start(card.id, { branch: scene.branch, repo: REPO });
  scene.store.link(card.id, { story: 'story-slot' });
  scene.store.done(card.id, { sha: 'abc1234', by: 'test', mergedAt: ago(5) });
  localStory(scene.home, 'story-slot', scene.checkout, scene.branch, {
    built_at: ago(1),
    head_oid: NEW_HEAD,
  });
  assert.deepEqual(storyColumns(await board(scene)), []);
});

test('two open cards on one branch stay one card, one story and both cards held', async () => {
  const scene = world();
  const first = scene.store.add({ title: 'One', repo: REPO, branch: scene.branch });
  const second = scene.store.add({ title: 'Two', repo: REPO, branch: scene.branch });
  for (const card of [first, second]) {
    scene.store.start(card.id, { branch: scene.branch, repo: REPO });
  }
  scene.store.link(first.id, { story: 'story-one' });
  localStory(
    scene.home,
    'story-one',
    scene.checkout,
    scene.branch,
    { card: first.id, built_at: ago(2), head_oid: OLD_HEAD },
    approval(ago(1), OLD_HEAD),
  );
  const cards = await board(scene);
  assert.equal(cards.length, 1);
  assert.deepEqual(
    [cards[0].backlog?.id, ...(cards[0].from_backlog ?? []).map((one) => one.id)]
      .filter(Boolean)
      .sort(),
    [first.id, second.id].sort(),
  );
});

function twoOpen(scene: World) {
  const cards = ['One', 'Two'].map((title) => {
    const card = scene.store.add({ title, repo: REPO, branch: scene.branch });
    scene.store.start(card.id, { branch: scene.branch, repo: REPO });
    return card;
  });
  return cards as [(typeof cards)[0], (typeof cards)[0]];
}

for (const approve of [false, true]) {
  const column = approve ? 'ship' : 'ready';
  test(`a story told with two open cards on the branch is recorded on one and is ${column}`, async () => {
    const scene = world();
    twoOpen(scene);
    tellAgain(scene, { id: '' }, { id: 'story-b', approve });
    assert.deepEqual(storyColumns(await board(scene)), [`story-b:${column}`]);
  });

  for (const hours of [0.2, 5]) {
    test(`a story told again ${hours} h after landing, with two open cards on the branch, is ${column}`, async () => {
      const scene = world();
      const landed = landedCard(scene, { hours });
      twoOpen(scene);
      tellAgain(scene, landed, { approve });
      assert.deepEqual(storyColumns(await board(scene)), [`story-a:${column}`]);
    });
  }
}

test('a second story told while the first card holds another story takes the empty card: both stories show', async () => {
  const scene = world();
  const [first] = twoOpen(scene);
  scene.store.link(first.id, { story: 'story-one' });
  localStory(
    scene.home,
    'story-one',
    scene.checkout,
    scene.branch,
    { card: first.id, built_at: ago(2), head_oid: OLD_HEAD },
    approval(ago(1), OLD_HEAD),
  );
  tellAgain(scene, { id: '' }, { id: 'story-b' });
  assert.deepEqual(storyColumns(await board(scene)).sort(), ['story-b:ready', 'story-one:ship']);
});

for (const newer of ['a', 'b']) {
  test(`two open cards with a story each and an author on B: the author and Working are on B's story, A's stays Ready to ship (${newer}'s story newer)`, async () => {
    const scene = world();
    const [cardA, cardB] = twoOpen(scene);
    for (const [letter, card] of [
      ['a', cardA],
      ['b', cardB],
    ] as const) {
      const hours = letter === newer ? 1 : 2;
      scene.store.link(card.id, { story: `story-${letter}` });
      localStory(
        scene.home,
        `story-${letter}`,
        scene.checkout,
        scene.branch,
        { card: card.id, built_at: ago(hours + 0.5), head_oid: OLD_HEAD },
        approval(ago(hours), OLD_HEAD),
      );
    }
    registerRuns(scene.home, {
      sid: 'abcdef01',
      name: 'author-b',
      kind: 'author',
      card: cardB.id,
      repo: REPO,
      branch: scene.branch,
      started: new Date(real - HOUR / 10),
      now: { state: 'running', at: new Date(real - 60 * 1000) },
    });
    const cards = await board(scene);
    const storyCard = (id: string) => cards.find((card) => card.story?.id === id);
    assert.equal(storyCard('story-b')?.column, 'working');
    assert.deepEqual(
      storyCard('story-b')?.agents.map((agent) => agent.name),
      ['author-b'],
    );
    assert.equal(storyCard('story-a')?.column, 'ship');
    assert.deepEqual(storyCard('story-a')?.agents, []);
  });
}
