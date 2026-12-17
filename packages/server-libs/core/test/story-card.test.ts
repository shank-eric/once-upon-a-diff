// A told local story records its card (core's story-card.ts): how the card is chosen, the slot it moves, and the retell rules.
// Real git repos and a temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { createLocalStory, reviewBranch } from '@once-upon-a-diff/stories/local/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { localStory } from '../src/features/review/story-lists.ts';
import { registerRuns } from '@once-upon-a-diff/state/test/helpers';
import {
  cardForTold,
  cardOfRun,
  recordStoryCard,
  whyNotCard,
} from '../src/features/cards/story-card.ts';

const commitFile = (repo: string, name: string): void => {
  writeFileSync(path.join(repo, name), `${name}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', name);
};

/** A repo of acme/widgets on `feat/x`, one commit past main, and a home. */
function world() {
  const home = tmp('home');
  const repo = tmp('repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  commitFile(repo, 'base.txt');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '-c', 'feat/x');
  commitFile(repo, 'x.txt');
  const tell = (id: string) => createLocalStory({ home, repo, base, head: 'feat/x', id });
  return { home, repo, base, store: new BacklogStore(home), tell };
}

const metaOf = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
const told = { id: 'local-x', title: 'X', repo: 'acme/widgets', branch: 'feat/x' };

test('--card names the card; the story moves the slot and the card is in its meta', () => {
  const { home, store, tell } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const { id, dir } = tell('local-x');
  assert.equal(cardForTold(home, told, { card: card.id }), card.id);
  recordStoryCard(home, { story: id, card: card.id, takeSlot: true });
  assert.equal(metaOf(dir).card, card.id);
  assert.equal(store.items().find((one) => one.id === card.id)?.story, id);
  const other = tell('local-y');
  recordStoryCard(home, { story: other.id, card: card.id, takeSlot: true });
  assert.equal(
    store.items().find((one) => one.id === card.id)?.story,
    other.id,
    'a told story takes the slot',
  );
  assert.throws(
    () => recordStoryCard(home, { story: id, card: 'bl_nonexistent1', takeSlot: true }),
    /no card/,
  );
});

test('the run named by --agent gives its card, matched by session and name', () => {
  const { home, store } = world();
  const mine = store.add({ title: 'Mine', repo: 'acme/widgets', branch: 'feat/x' });
  const theirs = store.add({ title: 'Theirs', repo: 'acme/widgets', branch: 'feat/y' });
  registerRuns(
    home,
    {
      sid: 'aaaa1111',
      name: 'tell-x',
      kind: 'storyteller',
      card: mine.id,
      started: '2026-12-01T10:00:00Z',
      now: { state: 'waiting', at: '2026-12-01T10:05:00Z' },
    },
    {
      sid: 'bbbb2222',
      name: 'tell-x',
      kind: 'storyteller',
      card: theirs.id,
      started: '2026-12-01T10:00:00Z',
      now: { state: 'waiting', at: '2026-12-01T10:05:00Z' },
    },
  );
  assert.equal(cardOfRun(home, 'tell-x', 'aaaa1111-full-session'), mine.id);
  assert.equal(cardOfRun(home, 'tell-x', 'bbbb2222-full-session'), theirs.id);
  assert.equal(
    cardOfRun(home, 'tell-x', 'cccc3333-full-session'),
    null,
    'another session: no match, never the newest',
  );
  assert.equal(cardOfRun(home, 'tell-x', null), null);
  assert.equal(
    cardForTold(home, told, { agent: 'tell-x', session: 'aaaa1111-full-session' }),
    mine.id,
  );
});

test('with no flag or run: the one open card on the branch; two warn and name one; none on a feature branch makes a card, on main none', () => {
  const { home, store } = world();
  const lines: string[] = [];
  const warn = (line: string) => lines.push(line);
  const one = store.add({ title: 'One', repo: 'acme/widgets', branch: 'feat/x' });
  assert.equal(cardForTold(home, told, {}, warn), one.id);
  store.add({ title: 'Two', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  assert.equal(cardForTold(home, told, {}, warn), one.id, 'the first empty slot');
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`went to ${one.id}.*pass --card`));

  const made = cardForTold(home, { ...told, id: 'local-z', branch: 'feat/z' }, {});
  const card = store.items().find((item) => item.id === made);
  assert.ok(card);
  assert.equal(card.source, 'story');
  assert.equal(card.branch, 'feat/z');
  assert.equal(card.story, 'local-z');
  const before = store.items().length;
  assert.equal(cardForTold(home, { ...told, branch: 'main' }, {}), null);
  assert.equal(
    store.items().length,
    before,
    'no card is made for a story that is not on a feature branch',
  );
});

test('a retell after the card landed rebinds to the open card; an open old card is kept with a warning', () => {
  const { home, store, tell } = world();
  const old = store.add({ title: 'Old', repo: 'acme/widgets', branch: 'feat/x' });
  const { id, dir } = tell('local-x');
  recordStoryCard(home, { story: id, card: old.id, takeSlot: true });
  const fresh = store.add({ title: 'Fresh', repo: 'acme/widgets', source: 'agent' });
  const lines: string[] = [];
  assert.equal(
    recordStoryCard(home, {
      story: id,
      card: fresh.id,
      takeSlot: true,
      warn: (line) => lines.push(line),
    }),
    old.id,
  );
  assert.equal(metaOf(dir).card, old.id, 'an open old card is kept');
  assert.equal(lines.length, 1);

  store.done(old.id, { landedAt: new Date().toISOString() } as never);
  assert.equal(recordStoryCard(home, { story: id, card: fresh.id, takeSlot: true }), fresh.id);
  assert.equal(metaOf(dir).card, fresh.id, 'a landed old card is rebound');
  assert.equal(
    store.items().find((one) => one.id === old.id)?.story,
    id,
    'the landed card keeps its frozen slot',
  );
  assert.equal(store.items().find((one) => one.id === fresh.id)?.story, id);
});

test('a story retold keeps its card (the same id, no flag)', () => {
  const { home, store, tell } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const { id, dir } = tell('local-x');
  recordStoryCard(home, { story: id, card: card.id, takeSlot: true });
  tell('local-x');
  assert.equal(metaOf(dir).card, card.id);
});

test('a storyless review fills an empty slot and never replaces one; a closed card takes only the meta', () => {
  const { home, repo, store } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const review = reviewBranch({ home, path: repo, branch: 'feat/x' });
  recordStoryCard(home, { story: review.id, card: card.id, takeSlot: false });
  assert.equal(metaOf(review.dir).card, card.id);
  assert.equal(
    store.items().find((one) => one.id === card.id)?.story,
    review.id,
    'filled while empty',
  );

  const taken = store.add({
    title: 'B',
    repo: 'acme/widgets',
    branch: 'feat/x',
    story: 'local-kept',
  });
  recordStoryCard(home, { story: review.id, card: taken.id, takeSlot: false });
  assert.equal(
    store.items().find((one) => one.id === taken.id)?.story,
    'local-kept',
    'never replaced',
  );

  const done = store.add({ title: 'C', repo: 'acme/widgets', branch: 'feat/x' });
  store.done(done.id, {} as never);
  const late = createLocalStory({
    home,
    repo,
    base: git(repo, 'rev-parse', 'main'),
    head: 'feat/x',
    id: 'local-late',
  });
  recordStoryCard(home, { story: late.id, card: done.id, takeSlot: true });
  assert.equal(metaOf(late.dir).card, done.id);
  assert.equal(
    store.items().find((one) => one.id === done.id)?.story,
    null,
    'a landed card is frozen',
  );
});

test('the inbox entry of a local story carries its card, and none before one is recorded', () => {
  const { home, store, tell } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const { id } = tell('local-x');
  const stories = new StoryStore({ home });
  assert.equal(localStory(stories, id)?.card, undefined);
  recordStoryCard(home, { story: id, card: card.id, takeSlot: true });
  assert.equal(localStory(stories, id)?.card, card.id);
});

test('a story with no repo gets a card only from the flag, the run or the card its meta names: no branch lookup, no new card', () => {
  const { home, store } = world();
  const stray = store.add({ title: 'Stray', branch: 'feat/x' });
  const norepo = { ...told, repo: null };
  assert.equal(
    cardForTold(home, norepo, {}),
    null,
    'a repo-less card on the branch name is not its card',
  );
  assert.equal(store.items().length, 1, 'no card is made');
  assert.equal(cardForTold(home, norepo, { card: stray.id }), stray.id);
});

test('the open stored card the meta already names comes before any branch lookup, a closed or missing one falls through', () => {
  const { home, store } = world();
  const lines: string[] = [];
  const warn = (line: string) => lines.push(line);
  const named = store.add({ title: 'Named', repo: 'acme/widgets' });
  store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'story' });
  assert.equal(cardForTold(home, { ...told, recorded: named.id }, {}, warn), named.id);
  assert.deepEqual(lines, [], 'no "names no card" warning');
  assert.equal(
    cardForTold(home, { ...told, recorded: named.id }, { card: 'bl_flag0000001' }),
    'bl_flag0000001',
    'the flag still wins',
  );
  assert.ok(cardForTold(home, { ...told, recorded: 'bl_gone00000001' }, {}, warn));
  assert.equal(lines.length, 1, 'a missing recorded card falls through to the lookup');
  store.done(named.id, {} as never);
  assert.ok(cardForTold(home, { ...told, recorded: named.id }, {}, warn));
  assert.equal(lines.length, 2, 'a closed one too');
});

test('with two open cards the story goes to the one whose slot names it, else an empty one, else findCard first; no other story is pushed off', () => {
  const { home, store, tell } = world();
  const cardA = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const cardB = store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  const first = tell('local-x');
  const lines: string[] = [];
  const warn = (line: string) => lines.push(line);
  const slotOf = (id: string) => store.items().find((one) => one.id === id)?.story;
  const place = (id: string) => {
    const card = cardForTold(home, { ...told, id }, {}, warn);
    assert.ok(card, 'a story with two open cards still gets one');
    recordStoryCard(home, { story: id, card, takeSlot: true });
    return card;
  };
  const home1 = place(first.id);
  assert.equal(slotOf(home1), first.id);
  const second = tell('local-y');
  const home2 = place(second.id);
  assert.notEqual(home2, home1, 'the empty slot, not the card holding the first story');
  assert.equal(slotOf(home1), first.id, 'the first story stays on its card');
  assert.equal(slotOf(home2), second.id);
  assert.equal(lines.length, 2);
  const again = cardForTold(home, { ...told, id: first.id }, {}, warn);
  assert.equal(again, home1, 'told again: the card whose slot names it');
  const third = tell('local-z');
  assert.ok([cardA.id, cardB.id].includes(place(third.id)), 'both full: findCard first');
});

test('whyNotCard: no value, no such card and an archived card are refused with a reason; a stored card passes', () => {
  const { home, store } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  assert.equal(whyNotCard(home, card.id), null);
  assert.match(whyNotCard(home, true) ?? '', /--card needs a card id/);
  assert.match(whyNotCard(home, 'bl_nope0000001') ?? '', /no card bl_nope0000001/);
  const kept = store.add({ title: 'Old', repo: 'acme/widgets' });
  const rows = readFileSync(store.file, 'utf8').split('\n').filter(Boolean);
  const mine = rows.filter((row) => row.includes(kept.id));
  mkdirSync(path.join(home, 'archive'), { recursive: true });
  writeFileSync(path.join(home, 'archive', 'backlog-2026-01.jsonl'), `${mine.join('\n')}\n`);
  writeFileSync(store.file, `${rows.filter((row) => !row.includes(kept.id)).join('\n')}\n`);
  assert.match(whyNotCard(home, kept.id) ?? '', /archived/);
});

test('a landed card named by --card or by the telling run is passed over: the story goes on the branch’s open card, else a new one; a dropped card stays', () => {
  const { home, store } = world();
  const landed = store.add({ title: 'Landed', repo: 'acme/widgets', branch: 'feat/x' });
  store.start(landed.id, { branch: 'feat/x' });
  store.done(landed.id, { sha: 'abc1234', by: 'test' });
  const flagged = cardForTold(home, told, { card: landed.id });
  assert.ok(flagged && flagged !== landed.id);
  assert.equal(store.items().find((one) => one.id === flagged)?.state, 'open');
  registerRuns(home, {
    sid: 'aaaa1111',
    name: 'tell-x',
    kind: 'storyteller',
    card: landed.id,
    started: '2026-12-01T10:00:00Z',
    now: { state: 'waiting', at: '2026-12-01T10:05:00Z' },
  });
  assert.equal(cardForTold(home, told, { agent: 'tell-x', session: 'aaaa1111-full' }), flagged);

  const dropped = store.add({ title: 'Dropped', repo: 'acme/widgets', branch: 'feat/y' });
  store.drop(dropped.id, 'test');
  assert.equal(cardForTold(home, told, { card: dropped.id }), dropped.id);
});
