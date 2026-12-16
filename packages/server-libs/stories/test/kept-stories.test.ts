/*
 * Stories of landed work live under <home>/kept-stories/ (placement.ts): the store finds a story at the home's root, under
 * kept-stories/, or both (kept-stories/'s wins), and an id named like one of the bridge's own folders is refused.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { indexStory, keptDirOf, storyDirFor } from '../src/placement.ts';
import { StoryStore } from '../src/store.ts';

function story(home: string, dir: string, title: string) {
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'meta.json'), { kind: 'local', title });
  writeJson(path.join(dir, 'chapters.json'), { title, chapters: [] });
  indexStory(home, path.basename(dir), dir);
}

test('a story is found at the root and under kept-stories/, and where the index says when a folder is in both', () => {
  const home = tmp('kept-home');
  story(home, path.join(home, 'local-root'), 'root');
  story(home, keptDirOf(home, 'local-kept'), 'kept');
  story(home, path.join(home, 'local-both'), 'root copy');
  story(home, keptDirOf(home, 'local-both'), 'kept copy');
  const store = new StoryStore({ home });
  assert.equal(store.dirOf('local-root'), path.join(home, 'local-root'));
  assert.equal(store.dirOf('local-kept'), keptDirOf(home, 'local-kept'));
  assert.equal(store.dirOf('local-both'), keptDirOf(home, 'local-both'));
  assert.equal(store.get('local-kept')?.title, 'kept');
  assert.deepEqual(
    store
      .list()
      .map((one) => one.id)
      .sort(),
    ['local-both', 'local-kept', 'local-root'],
  );
});

test('a story id equal to a folder of the bridge is refused', () => {
  const home = tmp('kept-reserved');
  for (const id of [
    'state',
    'cursors',
    'kept-stories',
    'usage',
    'reviews',
    'examples',
    'pending-listen',
    'bin',
    'parts',
  ]) {
    assert.throws(() => storyDirFor(home, id), /folder of the bridge/);
  }
  assert.ok(storyDirFor(home, 'local-ok').endsWith('local-ok'));
});

test('a story already moved to kept-stories/ is written there, not into a new root folder', () => {
  const home = tmp('kept-republish');
  story(home, keptDirOf(home, 'local-moved'), 'moved');
  assert.equal(storyDirFor(home, 'local-moved'), keptDirOf(home, 'local-moved'));
});
