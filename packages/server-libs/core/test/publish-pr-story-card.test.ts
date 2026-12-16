// A published PR story records the card it is for (recordPublishedCard), and keeps it when it is published again (publishPrStory
// writes meta.json whole). A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { publishPrStory } from '../src/features/publishing/publish.ts';
import { recordPublishedCard } from '../src/features/cards/story-card.ts';

const STORY = 'acme-widgets-7';

function folder(): string {
  const dir = tmp('pr-card-pub');
  writeJson(path.join(dir, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    title: 'Widgets',
    repo: 'acme/widgets',
  });
  writeJson(path.join(dir, 'chapters.json'), { chapters: [] });
  return dir;
}

const publish = (home: string, card?: string | null, warn?: (line: string) => void) => {
  const { id } = publishPrStory(home, { dir: folder(), allowUncovered: false });
  recordPublishedCard(home, { story: id, card, warn });
};

const cardOf = (home: string): string | null | undefined =>
  readMeta(new StoryStore({ home }).dirOf(STORY) ?? '')?.card;

test('publishing records the card and fills an empty slot, never taking a held one', () => {
  const home = tmp('pr-card-home');
  const store = new BacklogStore(home);
  const empty = store.add({ title: 'A', repo: 'acme/widgets' });
  publish(home, empty.id);
  assert.equal(cardOf(home), empty.id);
  assert.equal(store.items().find((one) => one.id === empty.id)?.story, STORY);

  const home2 = tmp('pr-card-home2');
  const store2 = new BacklogStore(home2);
  const held = store2.add({ title: 'B', repo: 'acme/widgets' });
  store2.link(held.id, { story: 'local-b' });
  publish(home2, held.id);
  assert.equal(cardOf(home2), held.id);
  assert.equal(
    store2.items().find((one) => one.id === held.id)?.story,
    'local-b',
    'the local story keeps the slot',
  );
});

test('publishing again keeps the card the story recorded, with or without one given', () => {
  const home = tmp('pr-card-again');
  const card = new BacklogStore(home).add({ title: 'A', repo: 'acme/widgets' });
  publish(home, card.id);
  publishPrStory(home, { dir: folder(), allowUncovered: false });
  assert.equal(cardOf(home), card.id, 'the publish alone keeps it');
  publish(home);
  assert.equal(cardOf(home), card.id);
});

test('publishing with no card, or one that is not stored, records none and makes none', () => {
  const home = tmp('pr-card-none');
  publish(home);
  assert.equal(cardOf(home), undefined);
  publish(home, 'bl_gone');
  assert.equal(cardOf(home), undefined);
  assert.equal(new BacklogStore(home).items().length, 0);
});

test('a story naming an open card keeps it when published for another, with a warning', () => {
  const home = tmp('pr-card-other');
  const store = new BacklogStore(home);
  const first = store.add({ title: 'A', repo: 'acme/widgets' });
  const second = store.add({ title: 'B', repo: 'acme/widgets' });
  publish(home, first.id);
  const warned: string[] = [];
  publish(home, second.id, (line) => warned.push(line));
  assert.equal(cardOf(home), first.id);
  assert.equal(warned.length, 1);
});

test('a story first published in the home keeps its card when its folder moves to the checkout', () => {
  const home = tmp('pr-card-move');
  const card = new BacklogStore(home).add({ title: 'A', repo: 'acme/widgets' });
  publish(home, card.id);
  const before = new StoryStore({ home }).dirOf(STORY);
  const { main } = worktreeFixture();
  writeFileSync(path.join(home, 'checkouts.json'), JSON.stringify({ 'acme/widgets': main }));
  publish(home);
  const after = new StoryStore({ home }).dirOf(STORY);
  assert.notEqual(after, before, 'the story moved to the checkout');
  assert.equal(cardOf(home), card.id);
});
