// A PR story lands on the card it recorded (`meta.card`), not on one the board finds by the PR's number or the story's newness; a story
// with no record still shows. Whole board builds, because the join spans stages/works.ts, cards and columns.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { CardKeeper } from '@once-upon-a-diff/core/features/cards/card-keeper';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { Board } from '../src/index.ts';
import { assignCards, startWork } from '../src/stages/works.ts';
import type { Work } from '../src/stages/types.ts';
import type { InboxStory } from '@once-upon-a-diff/contracts/types';
import { prWorkKey } from '@once-upon-a-diff/terms/ids';
import { registrySource } from '../src/sessions/sources.ts';
import { fakeWatcher, prInfo } from './board-fixtures.ts';

const REPO = 'acme/widgets';
const BRANCH = 'feat/a';

/** A PR story built `ageDays` days ago. */
function storyOf(home: string, id: string, number: number, extra: object = {}, ageDays = 0): void {
  writeJson(path.join(home, id, 'meta.json'), {
    kind: 'github',
    repo: REPO,
    number,
    pr_title: `PR ${number}`,
    head_ref: BRANCH,
    ...extra,
  });
  writeJson(path.join(home, id, 'chapters.json'), { title: `Story ${id}`, chapters: [] });
  const built = new Date(Date.now() - ageDays * 24 * 3600 * 1000);
  for (const name of ['meta.json', 'chapters.json']) {
    utimesSync(path.join(home, id, name), built, built);
  }
  indexStory(home, id, path.join(home, id));
}

async function cardsOf(home: string, infos = [prInfo(7, { branch: BRANCH })], keeper?: CardKeeper) {
  const { watcher } = fakeWatcher(infos, { [`${REPO}@${BRANCH}`]: null });
  const board = new Board(home, new StoryStore({ home }), watcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
    ...(keeper ? { keeper } : {}),
  });
  return (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
}

/** Three builds with the card keeper on, as the bridge runs them; the cards of the last. */
async function threeBuilds(home: string, infos = [prInfo(7, { branch: BRANCH })]) {
  const keeper = new CardKeeper(home, () => undefined);
  let cards = await cardsOf(home, infos, keeper);
  for (let build = 1; build < 3; build += 1) {
    cards = await cardsOf(home, infos, keeper);
  }
  return cards;
}

const RENAMED = 'feat/renamed';
const renamed = [prInfo(7, { branch: RENAMED })];

/** A card started on `branch`, holding a local story. */
function cardOn(store: BacklogStore, title: string, branch: string): string {
  const card = store.add({ title, repo: REPO });
  store.start(card.id, { branch, repo: REPO, by: 'test' });
  store.link(card.id, { story: `local-${title}` });
  return card.id;
}

/** Each card as `story:stored card ids it carries` */
const summary = (cards: Awaited<ReturnType<typeof cardsOf>>) =>
  cards.map(
    (card) =>
      `${card.story?.id ?? '-'}:${[card.backlog?.id, ...(card.from_backlog ?? []).map((one) => one.id)].filter(Boolean).join('+')}`,
  );

test('a PR story’s work is on the card it recorded, though its branch was renamed and the card holds a local story and no PR', () => {
  const home = tmp('pr-join-recorded');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'A', repo: REPO });
  store.start(card.id, { branch: BRANCH, repo: REPO, by: 'test' });
  store.link(card.id, { story: 'local-a' });
  const other = store.add({ title: 'B', repo: REPO });
  store.start(other.id, { branch: 'feat/b', repo: REPO, by: 'test' });
  const story = {
    id: 'acme-widgets-7',
    repo: REPO,
    number: 7,
    title: 'PR 7',
    branch: 'feat/renamed',
  };
  const work = (recorded?: string) => {
    const works = new Map<string, Work>();
    startWork(works, {
      key: prWorkKey(REPO, 7),
      repo: REPO,
      number: 7,
      branch: story.branch,
      story: { ...story, ...(recorded && { card: recorded }) } as InboxStory,
      mergedAt: null,
      title: story.title,
      built: true,
    });
    assignCards(works, store.items(), fakeWatcher().watcher);
    return works.get(prWorkKey(REPO, 7))?.card;
  };
  assert.equal(work(card.id), card.id);
  assert.equal(work(), undefined, 'with no record nothing is guessed');
  store.link(other.id, { pr: 7 });
  assert.equal(work(card.id), card.id, 'the record decides over a PR number on another card');
});

test('a PR story with no recorded card still shows', async () => {
  const home = tmp('pr-join-unrecorded');
  storyOf(home, 'acme-widgets-7', 7);
  const cards = await cardsOf(home);
  assert.deepEqual(
    cards.map((card) => card.story?.id),
    ['acme-widgets-7'],
  );
});

test('a PR story whose recorded card is not stored still shows, on the card the PR has', async () => {
  const home = tmp('pr-join-gone');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'B', repo: REPO });
  store.start(card.id, { branch: BRANCH, repo: REPO, by: 'test' });
  store.link(card.id, { pr: 7 });
  storyOf(home, 'acme-widgets-7', 7, { card: 'bl_gone0000001' });
  assert.deepEqual(summary(await cardsOf(home)), [`acme-widgets-7:${card.id}`]);
});

test('of two stories for one PR the recorded one is the work’s, even when it is the newer', async () => {
  const home = tmp('pr-join-two');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'A', repo: REPO });
  store.start(card.id, { branch: BRANCH, repo: REPO, by: 'test' });
  store.link(card.id, { pr: 7 });
  storyOf(home, 'story-recorded', 7, { card: card.id });
  storyOf(home, 'story-older', 7, {}, 3);
  const cards = await cardsOf(home);
  assert.deepEqual(summary(cards), [`story-recorded:${card.id}`]);
});

test('a PR whose branch was renamed: the card the story recorded sits on its PR, not in the Backlog, and the keeper makes no card', async () => {
  const home = tmp('pr-join-renamed');
  const store = new BacklogStore(home);
  const card = cardOn(store, 'a', BRANCH);
  storyOf(home, 'acme-widgets-7', 7, { card, head_ref: RENAMED });
  const before = await cardsOf(home, renamed);
  assert.deepEqual(summary(before), [`acme-widgets-7:${card}`]);
  assert.notEqual(before[0].column, 'backlog');
  const kept = await threeBuilds(home, renamed);
  assert.deepEqual(summary(kept), [`acme-widgets-7:${card}`]);
  assert.deepEqual(
    store.items().map((one) => [one.id, one.pr]),
    [[card, 7]],
    'no second card, and the PR is on the recorded one',
  );
});

test('two open cards on the PR’s branch: the PR goes on the one the story recorded, over the one with a story that ranks higher', async () => {
  const home = tmp('pr-join-two-cards');
  const store = new BacklogStore(home);
  const ranked = cardOn(store, 'b', BRANCH);
  const recorded = store.add({ title: 'c', repo: REPO });
  store.attach(recorded.id, { repo: REPO, branch: BRANCH });
  storyOf(home, 'acme-widgets-7', 7, { card: recorded.id });
  await threeBuilds(home);
  const pr = (id: string) => store.items().find((one) => one.id === id)?.pr;
  assert.equal(pr(recorded.id), 7);
  assert.equal(pr(ranked) ?? null, null);
  assert.equal(store.items().length, 2);
});

test('a story recorded on a landed card: the keeper makes no PR card for it', async () => {
  const home = tmp('pr-join-landed');
  const store = new BacklogStore(home);
  const landed = cardOn(store, 'd', BRANCH);
  store.done(landed, { sha: 'abc1234', by: 'test' });
  storyOf(home, 'acme-widgets-7', 7, { card: landed });
  await threeBuilds(home);
  assert.equal(store.items().length, 1);
});

for (const [why, stale] of [
  ['dropped', (store: BacklogStore, id: string) => store.drop(id, 'test')],
  ['holding another PR', (store: BacklogStore, id: string) => store.link(id, { pr: 99 })],
] as const) {
  test(`a story’s record on a card that is ${why} is none: the branch’s open card shows once, with the PR`, async () => {
    const home = tmp(`pr-join-stale-${why.replace(/ /g, '-')}`);
    const store = new BacklogStore(home);
    const old = cardOn(store, 'old', 'feat/old');
    const open = cardOn(store, 'b', BRANCH);
    store.attach(open, { repo: REPO, branch: BRANCH });
    stale(store, old);
    storyOf(home, 'acme-widgets-7', 7, { card: old });
    localStory(home, 'local-b', checkoutOf('widgets', BRANCH), BRANCH, { card: open });
    const whole = (cards: Awaited<ReturnType<typeof cardsOf>>) =>
      summary(cards)
        .filter((line) => !line.endsWith(`:${old}`))
        .sort();
    assert.deepEqual(whole(await cardsOf(home)), [`acme-widgets-7:${open}`]);
    assert.deepEqual(whole(await threeBuilds(home)), [`acme-widgets-7:${open}`]);
  });
}

/** A landed card A the story is recorded on (no PR number, a local story), and an open card B on the branch that holds PR 7. */
function landedRecordWorld(label: string) {
  const home = tmp(`pr-join-landed-record-${label}`);
  const store = new BacklogStore(home);
  const landed = cardOn(store, 'a', 'feat/old');
  store.done(landed, { sha: 'abc1234', by: 'test' });
  const open = store.add({ title: 'B', repo: REPO });
  store.attach(open.id, { repo: REPO, branch: BRANCH });
  store.link(open.id, { pr: 7 });
  storyOf(home, 'acme-widgets-7', 7, { card: landed });
  return { home, store, landed, open: open.id };
}

test('a story recorded on a landed card: an open card that holds the PR keeps it, in every build', async () => {
  const { home, store, landed, open } = landedRecordWorld('board');
  const whole = [`-:${landed}`, `acme-widgets-7:${open}`];
  assert.deepEqual(summary(await cardsOf(home)).sort(), whole);
  assert.deepEqual(summary(await threeBuilds(home)).sort(), whole);
  const pr = (id: string) => store.items().find((one) => one.id === id)?.pr ?? null;
  assert.equal(pr(open), 7);
  assert.equal(pr(landed), null);
  assert.equal(store.items().length, 2);
});

test('two open cards never hold one PR: the keeper’s PR card gives the number up to the recorded card', async () => {
  const home = tmp('pr-join-twin-keeper');
  const store = new BacklogStore(home);
  const twin = store.add({
    title: 'PR 7',
    repo: REPO,
    pr: 7,
    story: 'acme-widgets-7',
    source: 'pr',
  });
  const recorded = store.add({ title: 'A', repo: REPO });
  store.attach(recorded.id, { repo: REPO, branch: 'feat/other' });
  storyOf(home, 'acme-widgets-7', 7, { card: recorded.id });
  await threeBuilds(home);
  const holders = store.items().filter((one) => one.pr === 7 && !isClosed(one));
  assert.deepEqual(
    holders.map((one) => one.id),
    [recorded.id],
  );
  assert.equal(store.items().find((one) => one.id === twin.id)?.state, 'dropped');
});

test('two open cards never hold one PR: a card a person made keeps it, and the keeper writes nothing to the recorded card', async () => {
  const home = tmp('pr-join-twin-person');
  const store = new BacklogStore(home);
  const person = store.add({ title: 'P', repo: REPO });
  store.link(person.id, { pr: 7 });
  const recorded = store.add({ title: 'A', repo: REPO });
  store.attach(recorded.id, { repo: REPO, branch: 'feat/other' });
  storyOf(home, 'acme-widgets-7', 7, { card: recorded.id });
  await threeBuilds(home);
  const pr = (id: string) => store.items().find((one) => one.id === id)?.pr ?? null;
  assert.equal(pr(person.id), 7);
  assert.equal(pr(recorded.id), null);
  assert.equal(store.items().length, 2);
});

/** The recorded card with a keeper PR card that holds PR 7 beside it; `more` is what the PR card carries besides the PR. */
async function twinWorld(
  more: (home: string, twin: string) => void = () => undefined,
  facts: { story?: string; session?: string } = {},
) {
  const home = tmp('pr-join-twin-kept');
  const store = new BacklogStore(home);
  const twin = store.add({
    title: 'PR 7',
    repo: REPO,
    pr: 7,
    story: 'acme-widgets-7',
    source: 'pr',
    ...facts,
  });
  const recorded = store.add({ title: 'A', repo: REPO });
  store.attach(recorded.id, { repo: REPO, branch: 'feat/other' });
  storyOf(home, 'acme-widgets-7', 7, { card: recorded.id });
  more(home, twin.id);
  await threeBuilds(home);
  const after = store.items();
  const stateOf = (id: string) => after.find((one) => one.id === id)?.state;
  return { after, twin: twin.id, recorded: recorded.id, stateOf };
}

test('a PR card with a run on it is kept: a drop would leave the run on a dropped card', async () => {
  const world = await twinWorld((home, twin) =>
    writeFileSync(
      path.join(home, 'agents.jsonl'),
      JSON.stringify({
        op: 'start',
        v: 1,
        id: 'abcd1234:author',
        sid8: 'abcd1234',
        name: 'author',
        run: 'r_0000000001',
        at: new Date().toISOString(),
        kind: 'author',
        task: 't',
        card: twin,
      }) + '\n',
    ),
  );
  assert.notEqual(world.stateOf(world.twin), 'dropped');
  assert.equal(world.after.find((one) => one.id === world.recorded)?.pr ?? null, null);
});

test('a PR card with a session on it is kept', async () => {
  const world = await twinWorld(undefined, { session: 'abcd1234-aaaa-bbbb-cccc-1234567890ab' });
  assert.notEqual(world.stateOf(world.twin), 'dropped');
});

test('a PR card with another story on it is kept', async () => {
  const world = await twinWorld(undefined, { story: 'local-other' });
  assert.notEqual(world.stateOf(world.twin), 'dropped');
});
