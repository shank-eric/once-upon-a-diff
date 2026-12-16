// stories.json is the only map from a story id to its folder: a folder it does not name is not served, a damaged file is
// never read as "no stories" and then overwritten, and a failed index write throws with the repair named. A temp home.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { indexStory, keptDirOf } from '../src/placement.ts';
import { StoryStore } from '../src/store.ts';

function storyAt(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), { kind: 'local', base: 'main', head: 'HEAD' });
  return dir;
}

test('a story folder in the home that stories.json does not name is not served', () => {
  const home = tmp('store-index-only');
  storyAt(path.join(home, 'local-root'));
  storyAt(keptDirOf(home, 'local-kept'));
  const named = storyAt(path.join(home, 'local-named'));
  const store = new StoryStore({ home });
  assert.deepEqual(store.list(), []);
  assert.equal(store.dirOf('local-root'), null);
  assert.equal(store.get('local-kept'), null);
  indexStory(home, 'local-named', named);
  assert.deepEqual(
    store.list().map((story) => story.id),
    ['local-named'],
  );
});

test('a damaged stories.json serves nothing, reads write nothing, and the next writer keeps its bytes aside', () => {
  const home = tmp('store-index-damaged');
  const root = storyAt(path.join(home, 'local-root'));
  const checkout = storyAt(path.join(tmp('store-index-checkout'), '.once-upon', 'local-co'));
  indexStory(home, 'local-root', root);
  indexStory(home, 'local-co', checkout);
  const file = path.join(home, 'stories.json');
  const damaged = readFileSync(file, 'utf8').slice(0, -3);
  writeFileSync(file, damaged);
  const store = new StoryStore({ home });
  assert.deepEqual(store.list(), []);
  assert.equal(readFileSync(file, 'utf8'), damaged, 'a read does not touch the file');
  indexStory(home, 'local-new', storyAt(path.join(home, 'local-new')));
  const aside = readdirSync(home).filter((name) => name.startsWith('stories.json.broken-'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(path.join(home, aside[0]), 'utf8'), damaged);
});

test('a failed index write throws a message that says where the story is and how to record it', (ctx) => {
  if (process.getuid?.() === 0) {
    ctx.skip('root writes into a read-only folder');
    return;
  }
  const home = tmp('store-index-failed');
  const dir = storyAt(path.join(home, 'local-a'));
  chmodSync(home, 0o500);
  ctx.after(() => chmodSync(home, 0o700));
  assert.throws(
    () => indexStory(home, 'local-a', dir),
    (error: Error) =>
      error.message.includes('could not be recorded in stories.json') &&
      error.message.includes(`once-upon stories index local-a ${dir}`),
  );
});
