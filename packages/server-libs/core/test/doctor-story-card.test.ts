// The doctor's "Story and card disagree" line, from the cards in a temp home and the stories folders. No process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import {
  readStoryFacts,
  storiesCardCheck,
} from '../src/orchestration/bridge/doctor/story-checks.ts';

function storyIn(home: string, id: string, extra: object = {}): void {
  const dir = path.join(home, id);
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), {
    kind: 'local',
    repo_path: '/gone',
    repo: 'acme/widgets',
    base: 'main',
    head: 'HEAD',
    branch: 'feat/x',
    ...extra,
  });
  indexStory(home, id, dir);
}

function cardsHome() {
  const home = tmp('doctor-story-card');
  const store = new BacklogStore(home);
  const add = (branch: string, extra: object = {}) =>
    store.add({ title: 'c', repo: 'acme/widgets', branch, ...extra });
  return { home, add };
}

const found = (home: string) =>
  (
    storiesCardCheck({ home, fix: false, stories: () => readStoryFacts(home) } as never) as {
      level: string;
      name: string;
      detail: string;
    }[]
  ).filter((one) => one.name === 'Story and card disagree');

test('doctor: a card that also names the story is no disagreement; one that does not is, and a story with no card or a closed one is not', () => {
  const { home, add } = cardsHome();
  const keeper = add('feat/a', { story: 'local-a' });
  add('feat/a', { story: 'local-a' });
  const wrong = add('feat/b', { story: 'local-b' });
  const other = add('feat/b');
  storyIn(home, 'local-a', { card: keeper.id });
  storyIn(home, 'local-b', { card: other.id });
  storyIn(home, 'local-c');
  const warn = found(home);
  assert.equal(warn.length, 1);
  assert.equal(warn[0]!.level, 'WARN');
  assert.match(warn[0]!.detail, new RegExp(`${wrong.id}'s story local-b names ${other.id}`));
  assert.doesNotMatch(warn[0]!.detail, /local-a|local-c/);
});

test('doctor: a local story whose card holds another story in its slot is a WARN', () => {
  const { home, add } = cardsHome();
  const card = add('feat/a', { story: 'local-slot' });
  storyIn(home, 'local-slot');
  storyIn(home, 'local-told', { card: card.id });
  const warn = found(home);
  assert.match(warn[0]?.detail ?? '', /local-told.*whose story is local-slot/);
  assert.doesNotMatch(warn[0]?.detail ?? '', /local-slot names/);
});
