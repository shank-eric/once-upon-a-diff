// `doctor --fix` gives every served story folder its stories.json entry: missing ones added, dead ones repointed, a live one
// never moved; a plain doctor writes nothing. A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { indexStory, keptDirOf, readIndex } from '@once-upon-a-diff/stories/placement';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { storiesToIndex } from '../src/orchestration/bridge/story-index-repair.ts';
import { storiesIndexCheck } from '../src/orchestration/bridge/doctor/story-index-check.ts';
import { keepLandedStories } from '../src/orchestration/bridge/keep-stories.ts';

const NOT_FOUND = 'Recorded stories with no index entry and no home folder';

function storyAt(dir: string, extra: object = {}) {
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), { kind: 'local', base: 'main', head: 'HEAD', ...extra });
  return dir;
}
const indexBytes = (home: string) => readFileSync(path.join(home, 'stories.json'), 'utf8');

function world() {
  const home = tmp('index-repair');
  const missingRoot = storyAt(path.join(home, 'local-missing'));
  const missingKept = storyAt(keptDirOf(home, 'local-kept'));
  const deadRoot = storyAt(path.join(home, 'local-dead'));
  indexStory(home, 'local-dead', '/gone/worktree/.once-upon/local-dead');
  const top = tmp('index-checkout');
  const live = storyAt(path.join(top, '.once-upon', 'local-live'), { repo_path: top });
  indexStory(home, 'local-live', live);
  storyAt(path.join(home, 'local-live')); // a stale home copy of a story whose live entry is in a checkout
  indexStory(home, 'local-gone', '/gone/local-gone'); // no folder anywhere: left alone
  return { home, missingRoot, missingKept, deadRoot, live };
}

test('a dry run lists the missing and dead entries and writes nothing', () => {
  const { home } = world();
  const before = indexBytes(home);
  const found = storiesToIndex(home);
  assert.deepEqual(found.missing.sort(), ['local-kept', 'local-missing']);
  assert.deepEqual(found.dead, ['local-dead']);
  assert.equal(indexBytes(home), before);
  assert.ok(!existsSync(path.join(home, 'stories.json.lock')));
  const lines = storiesIndexCheck({ home, fix: false } as never) as {
    level: string;
    name: string;
  }[];
  assert.ok(lines.some((one) => one.name === 'Stories not in the index' && one.level === 'WARN'));
  assert.equal(indexBytes(home), before);
});

test('--fix repairs missing and dead entries, never repoints a live one, and a second run writes nothing', () => {
  const { home, missingRoot, missingKept, deadRoot, live } = world();
  storiesToIndex(home, { write: true });
  const index = readIndex(home);
  assert.equal(index['local-missing'], missingRoot);
  assert.equal(index['local-kept'], missingKept);
  assert.equal(index['local-dead'], deadRoot);
  assert.equal(index['local-live'], live);
  assert.equal(index['local-gone'], '/gone/local-gone');
  const after = indexBytes(home);
  const second = storiesToIndex(home, { write: true });
  assert.deepEqual([second.missing, second.dead], [[], []]);
  assert.equal(indexBytes(home), after);
  const lines = storiesIndexCheck({ home, fix: false } as never) as unknown[];
  assert.deepEqual(lines, []);
});

test('a stories.json holding [] or broken JSON is set aside with its bytes kept, and rebuilt from the folders', () => {
  for (const bytes of ['[]', '{"local-a":']) {
    const home = tmp('index-repair-broken');
    const root = storyAt(path.join(home, 'local-a'));
    writeFileSync(path.join(home, 'stories.json'), bytes);
    const lines = storiesIndexCheck({ home, fix: false } as never) as { name: string }[];
    assert.ok(lines.some((one) => one.name === 'stories.json unreadable'));
    assert.equal(indexBytes(home), bytes, 'a dry run leaves it');
    storiesIndexCheck({ home, fix: true } as never);
    assert.equal(readIndex(home)['local-a'], root);
    const aside = readdirSync(home).filter((name) => name.startsWith('stories.json.broken-'));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(path.join(home, aside[0]), 'utf8'), bytes);
  }
});

type Line = { level: string; name: string; detail: string };
const brokenIn = (home: string) =>
  readdirSync(home).filter((name) => name.startsWith('stories.json.broken-'));

test('--fix on a broken stories.json with no story to index really sets it aside, and says so only then', () => {
  const home = tmp('index-repair-empty');
  writeFileSync(path.join(home, 'stories.json'), '[]');
  storiesIndexCheck({ home, fix: true } as never);
  assert.ok(!existsSync(path.join(home, 'stories.json')));
  const [aside] = brokenIn(home);
  assert.equal(readFileSync(path.join(home, aside), 'utf8'), '[]');
  const lines = storiesIndexCheck({ home, fix: false } as never) as Line[];
  assert.ok(!lines.some((one) => one.name === 'stories.json unreadable'));
});

test('doctor warns while a stories.json.broken-* file sits in the home, naming it, and the warning goes with the file', () => {
  const home = tmp('index-repair-warn');
  writeFileSync(path.join(home, 'stories.json.broken-1-0'), '[1]');
  const lines = storiesIndexCheck({ home, fix: false } as never) as Line[];
  const warn = lines.find((one) => one.level === 'WARN');
  assert.ok(warn);
  assert.match(warn.detail, /stories\.json\.broken-1-0/);
  assert.match(warn.detail, /once-upon stories index ID DIR/);
  rmSync(path.join(home, 'stories.json.broken-1-0'));
  assert.deepEqual(storiesIndexCheck({ home, fix: false } as never), []);
});

test('a stories.json that cannot be read is a WARN, never set aside, and doctor does not throw', (ctx) => {
  if (process.getuid?.() === 0) {
    ctx.skip('root reads a mode-000 file');
    return;
  }
  const home = tmp('index-repair-eacces');
  storyAt(path.join(home, 'local-a'));
  const file = path.join(home, 'stories.json');
  writeFileSync(file, '{"local-b":"/x"}');
  chmodSync(file, 0o000);
  ctx.after(() => chmodSync(file, 0o600));
  for (const fix of [false, true]) {
    const lines = storiesIndexCheck({ home, fix } as never) as Line[];
    assert.ok(lines.some((one) => one.level === 'WARN' && /EACCES/.test(one.detail)));
  }
  assert.deepEqual(brokenIn(home), []);
  chmodSync(file, 0o600);
  assert.equal(readFileSync(file, 'utf8'), '{"local-b":"/x"}');
});

test('a landed root story that moves to kept-stories/ has its entry follow it, and one the index does not name stays', () => {
  const home = tmp('index-keep');
  const unindexed = storyAt(path.join(home, 'local-one'));
  const indexed = storyAt(path.join(home, 'local-two'));
  indexStory(home, 'local-two', indexed);
  for (const id of ['local-one', 'local-two']) {
    writeJson(path.join(home, 'state', id, 'merged.json'), { why: 'merged' });
  }
  assert.deepEqual(keepLandedStories(home), ['local-two']);
  assert.equal(readIndex(home)['local-two'], keptDirOf(home, 'local-two'));
  assert.ok(existsSync(unindexed));
});

test('a home folder missing from stories.json is not served, and the repair finds it and adds it', () => {
  const home = tmp('index-repair-scan');
  const root = storyAt(path.join(home, 'local-root'));
  const kept = storyAt(keptDirOf(home, 'local-kept'));
  const store = new StoryStore({ home });
  assert.deepEqual(store.list(), []);
  const before = storiesToIndex(home);
  assert.deepEqual(before.missing.sort(), ['local-kept', 'local-root']);
  assert.deepEqual(store.list(), [], 'a dry run indexes nothing');
  storiesToIndex(home, { write: true });
  assert.deepEqual(
    store
      .dirs()
      .map(({ dir }) => dir)
      .sort(),
    [kept, root].sort(),
  );
});

test('a lost or damaged stories.json is rebuilt from the home folders only, and the warning counts the recorded stories it cannot find', () => {
  for (const lose of [(file: string) => writeFileSync(file, '{"local-a":'), () => undefined]) {
    const home = tmp('index-repair-lost');
    const root = storyAt(path.join(home, 'local-a'));
    const checkout = storyAt(path.join(tmp('index-lost-checkout'), '.once-upon', 'local-co'));
    writeJson(path.join(home, 'story-kinds.json'), {
      'local-a': 'local',
      'local-co': 'local',
      'local-gone': 'local',
    });
    lose(path.join(home, 'stories.json'));
    const plain = storiesIndexCheck({ home, fix: false } as never) as Line[];
    const warn = plain.find((one) => one.name === NOT_FOUND);
    assert.ok(warn);
    assert.match(warn.detail, /2 stories recorded/);
    const fixed = storiesIndexCheck({ home, fix: true } as never) as Line[];
    assert.match(fixed.find((one) => one.name === NOT_FOUND)?.detail ?? '', /2 stories recorded/);
    assert.deepEqual(readIndex(home), { 'local-a': root });
    assert.equal(new StoryStore({ home }).dirOf('local-co'), null);
    assert.ok(existsSync(checkout), 'the checkout story is left where it is');
  }
});

test('the recorded-but-unplaced warning outlives the first write to a lost index, and --fix', () => {
  const home = tmp('index-repair-outlives');
  storyAt(path.join(home, 'local-a'));
  const checkout = storyAt(path.join(tmp('index-outlives-checkout'), '.once-upon', 'local-co'));
  writeJson(path.join(home, 'story-kinds.json'), { 'local-a': 'local', 'local-gone': 'local' });
  indexStory(home, 'local-co', checkout); // a writer recreates stories.json before doctor runs
  const plain = storiesIndexCheck({ home, fix: false } as never) as Line[];
  assert.match(plain.find((one) => one.name === NOT_FOUND)?.detail ?? '', /1 stories recorded/);
  storiesIndexCheck({ home, fix: true } as never);
  const again = storiesIndexCheck({ home, fix: false } as never) as Line[];
  assert.match(again.find((one) => one.name === NOT_FOUND)?.detail ?? '', /1 stories recorded/);
});

test('an entry the store refuses is dead: --fix repoints it to the home copy', () => {
  const home = tmp('index-repair-refused');
  const copy = storyAt(path.join(home, 'local-r'));
  const checkout = storyAt(path.join(tmp('index-refused-checkout'), '.once-upon', 'local-r'));
  writeJson(path.join(home, 'story-kinds.json'), { 'local-r': 'github' }); // the checkout's meta says local
  indexStory(home, 'local-r', checkout);
  assert.equal(new StoryStore({ home }).dirOf('local-r'), null);
  assert.deepEqual(storiesToIndex(home).dead, ['local-r']);
  storiesIndexCheck({ home, fix: true } as never);
  assert.equal(new StoryStore({ home }).dirOf('local-r'), copy);
});

test('a restored index naming the old home is repaired by --fix from the home folders', () => {
  const home = tmp('index-repair-restored');
  const root = storyAt(path.join(home, 'local-a'));
  const kept = storyAt(keptDirOf(home, 'local-k'));
  indexStory(home, 'local-a', '/old/home/local-a');
  indexStory(home, 'local-k', '/old/home/kept-stories/local-k');
  assert.deepEqual(new StoryStore({ home }).list(), []);
  storiesIndexCheck({ home, fix: true } as never);
  assert.deepEqual(readIndex(home), { 'local-a': root, 'local-k': kept });
});

test('a damaged stories.json is never overwritten as empty: --fix keeps its bytes and the rebuilt file lists the home stories', () => {
  const home = tmp('index-repair-keep-bytes');
  const root = storyAt(path.join(home, 'local-a'));
  const damaged = '{"local-a": "' + root;
  writeFileSync(path.join(home, 'stories.json'), damaged);
  assert.deepEqual(new StoryStore({ home }).list(), []);
  assert.equal(indexBytes(home), damaged, 'reading a damaged file writes nothing');
  storiesIndexCheck({ home, fix: true } as never);
  const [aside] = brokenIn(home);
  assert.equal(readFileSync(path.join(home, aside), 'utf8'), damaged);
  assert.equal(new StoryStore({ home }).dirOf('local-a'), root);
});
