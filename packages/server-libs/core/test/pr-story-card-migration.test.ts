// `doctor --fix` records a card on an old PR story that is not merged: the one card that names it, else the one card that holds
// its PR; it journals the write, lists the rest, skips merged stories, and can be undone. A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { prStories } from '../src/features/review/story-lists.ts';
import {
  prJournalFile,
  prStoriesToCard,
  prStoryCardLines,
  undoPrStoryCards,
} from '../src/orchestration/bridge/pr-story-card-migration.ts';
import { prStoriesCardCheck } from '../src/orchestration/bridge/doctor/pr-story-card-check.ts';

function storyIn(home: string, number: number, extra: object = {}): string {
  const id = `acme-widgets-${number}`;
  writeJson(path.join(home, id, 'chapters.json'), { title: 't', chapters: [] });
  const file = path.join(home, id, 'meta.json');
  writeJson(file, {
    kind: 'github',
    repo: 'acme/widgets',
    number,
    published_at: '2026-12-01T00:00:00.000Z',
    ...extra,
  });
  indexStory(home, id, path.join(home, id));
  return file;
}
const cardOf = (file: string) => JSON.parse(readFileSync(file, 'utf8')).card;

function world() {
  const home = tmp('pr-card-migrate');
  const store = new BacklogStore(home);
  const named = store.add({ title: 'N', repo: 'acme/widgets', story: 'acme-widgets-1' });
  const holder = store.add({ title: 'H', repo: 'acme/widgets', pr: 2 });
  const files = {
    named: storyIn(home, 1),
    holder: storyIn(home, 2),
    nobody: storyIn(home, 3),
    merged: storyIn(home, 4),
    has: storyIn(home, 5, { card: named.id }),
  };
  store.add({ title: 'M', repo: 'acme/widgets', pr: 4 });
  writeJson(path.join(home, 'state', 'acme-widgets-4', 'merged.json'), {
    at: '2026-12-02T00:00:00Z',
  });
  return { home, named, holder, files };
}

test('a dry run lists what it would write and writes nothing', () => {
  const { home, named, holder, files } = world();
  const dry = prStoriesToCard(home);
  assert.deepEqual(dry.done, [
    { id: 'acme-widgets-1', card: named.id, step: 'named' },
    { id: 'acme-widgets-2', card: holder.id, step: 'pr' },
  ]);
  assert.deepEqual(
    dry.listed.map((one) => one.id),
    ['acme-widgets-3'],
    'a merged story and one with a card are not looked at',
  );
  assert.equal(cardOf(files.named), undefined);
  assert.ok(!existsSync(prJournalFile(home)));
  assert.match(prStoryCardLines(dry).join('\n'), /alone {2}acme-widgets-3 \(no card names it/);
});

test('--fix writes the two links, journals them, and a second run writes nothing', () => {
  const { home, named, holder, files } = world();
  prStoriesToCard(home, { write: true });
  assert.equal(cardOf(files.named), named.id);
  assert.equal(cardOf(files.holder), holder.id);
  assert.equal(cardOf(files.nobody), undefined);
  assert.equal(cardOf(files.merged), undefined);
  const journal = readFileSync(prJournalFile(home), 'utf8');
  assert.deepEqual(prStoriesToCard(home, { write: true }).done, []);
  assert.equal(readFileSync(prJournalFile(home), 'utf8'), journal);
});

test('the undo takes back only what was written, and leaves a story published again since', () => {
  const { home, named, files } = world();
  prStoriesToCard(home, { write: true });
  const meta = JSON.parse(readFileSync(files.holder, 'utf8'));
  writeFileSync(
    files.holder,
    JSON.stringify({ ...meta, published_at: '2026-12-09T00:00:00.000Z' }),
  );
  assert.deepEqual(undoPrStoryCards(home), {
    undone: ['acme-widgets-1'],
    kept: ['acme-widgets-2'],
  });
  assert.equal(cardOf(files.named), undefined);
  assert.ok(cardOf(files.holder), 'the story published again keeps its card');
  assert.equal(cardOf(files.has), named.id, 'a story the migration did not write keeps its card');
  assert.deepEqual(undoPrStoryCards(home), { undone: [], kept: [] });
});

test('doctor: a plain run only reports, --fix writes', () => {
  const { home, files } = world();
  const env = (fix: boolean) => ({ home, fix }) as never;
  const dry = prStoriesCardCheck(env(false)) as { level: string; name: string }[];
  assert.deepEqual(
    dry.map((one) => `${one.level} ${one.name}`),
    ['INFO PR stories name their card', 'INFO PR stories with no card recorded'],
  );
  assert.equal(cardOf(files.named), undefined);
  const fixed = prStoriesCardCheck(env(true)) as { level: string }[];
  assert.equal(fixed[0].level, 'PASS');
  assert.ok(cardOf(files.named));
});

test('the repair and its undo leave every PR story built when it was, as the board reads it', () => {
  const { home, named, holder } = world();
  for (const number of [1, 2]) {
    const when = new Date(Date.now() - number * 3 * 24 * 3600 * 1000);
    for (const name of ['meta.json', 'chapters.json']) {
      utimesSync(path.join(home, `acme-widgets-${number}`, name), when, when);
    }
  }
  const read = () => prStories(new StoryStore({ home }), { now: Date.now() });
  const stripped = (list: ReturnType<typeof read>) => list.map(({ card: _card, ...rest }) => rest);
  const before = read();
  prStoriesToCard(home, { write: true });
  const after = read();
  assert.deepEqual(
    after.filter((one) => [1, 2].includes(one.number)).map((one) => one.card),
    [named.id, holder.id],
  );
  assert.deepEqual(stripped(after), stripped(before));
  undoPrStoryCards(home);
  assert.deepEqual(read(), before);
});

test('a dropped card is never the story’s, and a card in the store and the archive counts once', () => {
  const home = tmp('pr-card-migrate-dupes');
  const store = new BacklogStore(home);
  const dropped = store.add({ title: 'D', repo: 'acme/widgets', pr: 1 });
  store.drop(dropped.id, 'test');
  const live = store.add({ title: 'L', repo: 'acme/widgets', pr: 1 });
  const onlyDropped = store.add({ title: 'O', repo: 'acme/widgets', pr: 2 });
  store.drop(onlyDropped.id, 'test');
  const other = store.add({ title: 'P', repo: 'acme/widgets', pr: 9, story: 'acme-widgets-3' });
  const twice = store.add({ title: 'T', repo: 'acme/widgets', pr: 4 });
  mkdirSync(path.join(home, 'archive'));
  copyFileSync(store.file, path.join(home, 'archive', 'backlog-2026-10.jsonl'));
  for (const number of [1, 2, 3, 4]) {
    storyIn(home, number);
  }
  const { done, listed } = prStoriesToCard(home);
  assert.deepEqual(done, [
    { id: 'acme-widgets-1', card: live.id, step: 'pr' },
    { id: 'acme-widgets-4', card: twice.id, step: 'pr' },
  ]);
  assert.deepEqual(
    listed.map((one) => one.id),
    ['acme-widgets-2', 'acme-widgets-3'],
    `only a dropped card holds PR 2, and card ${other.id} holds PR 9`,
  );
});

test('a landed card that names the story loses it to the open card that holds the PR', () => {
  const home = tmp('pr-card-migrate-landed');
  const store = new BacklogStore(home);
  const landed = store.add({ title: 'A', repo: 'acme/widgets', story: 'acme-widgets-7' });
  store.done(landed.id, { sha: 'abc1234', by: 'test' });
  const open = store.add({ title: 'B', repo: 'acme/widgets', pr: 7 });
  const file = storyIn(home, 7);
  assert.deepEqual(prStoriesToCard(home, { write: true }).done, [
    { id: 'acme-widgets-7', card: open.id, step: 'pr' },
  ]);
  assert.equal(cardOf(file), open.id);
});
