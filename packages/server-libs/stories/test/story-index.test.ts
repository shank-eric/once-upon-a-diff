// stories.json is written under its lock by every writer that places a story, and a file that is not a plain object is set aside.
// Two child processes run indexStory at once (the lock is across processes); a temp home, nothing else spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import {
  brokenIndexFiles,
  indexProblem,
  indexStory,
  keptDirOf,
  readIndex,
  storyDirFor,
} from '../src/placement.ts';

const brokenFiles = (home: string) =>
  readdirSync(home).filter((name) => name.startsWith('stories.json.broken-'));

test('storyDirFor makes the folder and leaves the index to the writer, which indexes once the story is there', () => {
  const home = tmp('index-root');
  const root = storyDirFor(home, 'local-root');
  assert.equal(root, path.join(home, 'local-root'));
  assert.equal(readIndex(home)['local-root'], undefined);
});

test('a story told again after it was kept goes to its kept folder', () => {
  const home = tmp('index-kept');
  const kept = keptDirOf(home, 'local-moved');
  mkdirSync(kept, { recursive: true });
  assert.equal(storyDirFor(home, 'local-moved'), kept);
});

test('indexing the entry that is already there writes nothing and makes no lock', () => {
  const home = tmp('index-same');
  indexStory(home, 'local-a', '/x/local-a');
  const before = readFileSync(path.join(home, 'stories.json'), 'utf8');
  indexStory(home, 'local-a', '/x/local-a');
  assert.equal(readFileSync(path.join(home, 'stories.json'), 'utf8'), before);
  assert.ok(!existsSync(path.join(home, 'stories.json.lock')));
});

test('processes indexing at once lose no entry', async () => {
  const home = tmp('index-race');
  const script = path.join(tmp('index-script'), 'index.ts');
  writeFileSync(
    script,
    `import { indexStory } from ${JSON.stringify(path.resolve(import.meta.dirname, '../src/placement.ts'))};
const [home, who] = process.argv.slice(2);
for (let n = 0; n < 15; n++) indexStory(home, 'local-' + who + '-' + n, '/x/' + who + '/' + n);
`,
  );
  const codes = await Promise.all(
    ['a', 'b', 'c'].map(
      (who) =>
        new Promise((resolve) =>
          spawn(process.execPath, [script, home, who], { stdio: 'inherit' }).on('close', resolve),
        ),
    ),
  );
  assert.deepEqual(codes, [0, 0, 0]);
  assert.equal(Object.keys(readIndex(home)).length, 45);
  assert.ok(!existsSync(path.join(home, 'stories.json.lock')));
});

for (const [name, bytes] of [
  ['an empty array', '[]'],
  ['broken JSON', '{"local-a": "/x/a",'],
  ['a string', '"x"'],
  ['null', 'null'],
] as const) {
  test(`a stories.json holding ${name} is set aside with its bytes kept, and the entry lands`, () => {
    const home = tmp('index-broken');
    writeFileSync(path.join(home, 'stories.json'), bytes);
    assert.equal(indexProblem(home), 'unreadable');
    assert.deepEqual(readIndex(home), {});
    indexStory(home, 'local-new', '/x/local-new');
    assert.deepEqual(readIndex(home), { 'local-new': '/x/local-new' });
    assert.equal(indexProblem(home), null);
    const [aside, ...more] = brokenFiles(home);
    assert.equal(more.length, 0);
    assert.equal(readFileSync(path.join(home, aside), 'utf8'), bytes);
  });
}

test('a second break in the same moment does not overwrite the first aside', (ctx) => {
  const home = tmp('index-broken-twice');
  ctx.mock.method(Date, 'now', () => 1_000);
  writeFileSync(path.join(home, 'stories.json'), '[1]');
  indexStory(home, 'local-a', '/x/a');
  writeFileSync(path.join(home, 'stories.json'), '[2]');
  indexStory(home, 'local-b', '/x/b');
  assert.deepEqual(brokenFiles(home).sort(), [
    'stories.json.broken-1000-0',
    'stories.json.broken-1000-1',
  ]);
  const kept = brokenFiles(home).map((name) => readFileSync(path.join(home, name), 'utf8'));
  assert.deepEqual(kept.sort(), ['[1]', '[2]']);
  assert.deepEqual(readIndex(home), { 'local-b': '/x/b' });
});

test('a stories.json that cannot be read is left as it is: indexStory throws, readers get {}', (ctx) => {
  const home = tmp('index-eacces');
  indexStory(home, 'local-a', '/x/a');
  const file = path.join(home, 'stories.json');
  const before = readFileSync(file, 'utf8');
  chmodSync(file, 0o000);
  ctx.after(() => chmodSync(file, 0o600));
  if (process.getuid?.() === 0) {
    ctx.skip('root reads a mode-000 file');
    return;
  }
  assert.throws(() => indexProblem(home), /EACCES/);
  assert.throws(() => indexStory(home, 'local-b', '/x/b'), /EACCES/);
  assert.deepEqual(readIndex(home), {});
  assert.deepEqual(brokenFiles(home), []);
  chmodSync(file, 0o600);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(brokenIndexFiles(home), []);
});
