import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { githubStory } from '@once-upon-a-diff/test-kit/stories';
import { storyData } from '../src/story-data.ts';
import { chaptersOf } from '../src/chapters.ts';
import { chapterProblems } from '../src/validate.ts';
import {
  SHOT_LIMITS,
  addShot,
  chapterShotProblems,
  pngSize,
  readShot,
  shotOf,
  shotsDir,
  storyShotProblems,
} from '../src/story-shots.ts';

const shot = (id: string, extra = {}) => ({ id, file: `${id}.png`, caption: id, ...extra });

test('pngSize reads the width and height from the header, and refuses what is not a PNG or is too big', () => {
  assert.deepEqual(pngSize(pngBytes(40, 30)), { width: 40, height: 30 });
  assert.equal(pngSize(Buffer.from('GIF89a not a png at all, but long enough')), null);
  assert.equal(pngSize(pngBytes(40, 30).subarray(0, 20)), null, 'cut inside the header');
  assert.equal(
    pngSize(pngBytes(SHOT_LIMITS.viewport.width + 1, 10)),
    null,
    'wider than the viewport',
  );
  assert.equal(
    pngSize(pngBytes(10, SHOT_LIMITS.maxHeight + 1)),
    null,
    'taller than a full page may be',
  );
  const big = Buffer.concat([pngBytes(10, 10), Buffer.alloc(SHOT_LIMITS.bytes)]);
  assert.equal(pngSize(big), null, 'over the file size limit');
});

test('addShot copies a PNG into the story folder (owner-only shots/), readShot gives it back as base64', () => {
  const dir = tmp('shots');
  const source = path.join(tmp('shots-src'), 'in.png');
  writeFileSync(source, pngBytes(64, 48));
  assert.deepEqual(addShot(dir, source, 'form-1.png'), {
    file: 'form-1.png',
    width: 64,
    height: 48,
  });
  const read = readShot(dir, 'form-1.png');
  assert.equal(read?.mime, 'image/png');
  assert.equal(Buffer.from(read!.data, 'base64').equals(readFileSync(source)), true);
  assert.deepEqual(readdirSync(shotsDir(dir)), ['form-1.png'], 'no temp file is left');
  assert.equal(statSync(shotsDir(dir)).mode & 0o777, 0o700, "the folder is the owner's alone");
});

test('addShot refuses a bad name and a file that is not a PNG, and writes nothing', () => {
  const dir = tmp('shots');
  const source = path.join(tmp('shots-src'), 'in.png');
  writeFileSync(source, pngBytes(8, 8));
  for (const name of ['../x.png', 'A.png', 'x.jpg', '.png', `${'a'.repeat(80)}.png`]) {
    assert.throws(() => addShot(dir, source, name), /not a shot name/, name);
  }
  const text = path.join(tmp('shots-src'), 'text.png');
  writeFileSync(text, 'plain text, named like a picture');
  assert.throws(() => addShot(dir, text, 'ok.png'), /not a PNG/);
  assert.throws(() => readdirSync(shotsDir(dir)), /ENOENT/, 'no shots/ folder was made');
});

test('readShot answers null for a missing file, a bad name, a traversal, a link and a file that is no PNG', () => {
  const dir = tmp('shots');
  const outside = path.join(tmp('shots-out'), 'secret.png');
  writeFileSync(outside, pngBytes(8, 8));
  mkdirSync(shotsDir(dir), { recursive: true });
  symlinkSync(outside, path.join(shotsDir(dir), 'link.png'));
  writeFileSync(path.join(shotsDir(dir), 'text.png'), 'not a picture');
  for (const name of [
    'gone.png',
    '../meta.json',
    '..%2fmeta.json',
    'a/b.png',
    'link.png',
    'text.png',
    '',
  ]) {
    assert.equal(readShot(dir, name), null, name);
  }
});

test('shotOf normalizes a shot and drops one with no id or a file name no shot has', () => {
  assert.deepEqual(
    shotOf({
      ...shot('form'),
      id: ' form ',
      caption: ` ${'x'.repeat(300)} `,
      source: 'local-stack',
      refs: ['a'],
      at: 'abc1234def',
    }),
    {
      id: 'form',
      file: 'form.png',
      caption: 'x'.repeat(SHOT_LIMITS.caption),
      source: 'local-stack',
      refs: ['a'],
      width: 0,
      height: 0,
      at: 'abc1234def',
    },
  );
  assert.equal(shotOf({ id: 'x', file: '../x.png' }), null);
  assert.equal(shotOf({ id: ' ', file: 'x.png' }), null);
  assert.equal(shotOf(null), null);
  assert.equal(shotOf({ id: 'x', file: 'x.png', source: 'anything' as 'mocks' })?.source, 'mocks');
});

test("chaptersOf carries a chapter's shots, and a chapter with none has no `shots` key", () => {
  const [one, two] = chaptersOf({
    chapters: [
      { key: 'a', title: 'A', shots: [shot('form'), { id: '', file: 'x.png' }] },
      { key: 'b', title: 'B' },
    ],
  });
  assert.deepEqual(
    one.shots?.map((entry) => entry.id),
    ['form'],
  );
  assert.equal('shots' in two, false);
});

test('chapter shot problems: too many, a bad id, a used id, a bad file name, a ref the chapter lacks, and too many in the story', () => {
  const refs = [{ id: 'save', path: 'a.js' }];
  assert.deepEqual(chapterShotProblems({ refs, shots: [shot('form', { refs: ['save'] })] }, 1), []);
  assert.deepEqual(chapterShotProblems({ refs }, 1), []);
  const many = Array.from({ length: SHOT_LIMITS.perChapter + 1 }, (_, i) => shot(`s${i}`));
  assert.match(
    chapterShotProblems({ shots: many }, 2).join('\n'),
    /chapter 2 has 4 shots, at most 3/,
  );
  const bad = chapterShotProblems(
    {
      refs,
      shots: [
        shot('Bad Id'),
        shot('x'),
        shot('x'),
        { id: 'y', file: 'y.gif' },
        shot('z', { refs: ['gone'] }),
      ],
    },
    1,
  ).join('\n');
  assert.match(bad, /shot "Bad Id" is not an id/);
  assert.match(bad, /shot "x" is used twice/);
  assert.match(bad, /shot "y" has a file name no shot has/);
  assert.match(bad, /shot "z" shows ref "gone", which the chapter does not have/);
  assert.deepEqual(chapterShotProblems({ shots: 'no' }, 3), ['chapter 3: shots must be a list']);
  const chapters = Array.from({ length: 5 }, (_, chapterIndex) => ({
    shots: Array.from({ length: 3 }, (_, i) => shot(`c${chapterIndex}s${i}`)),
  }));
  assert.deepEqual(storyShotProblems(chapters), ['the story has 15 shots, at most 12']);
  assert.deepEqual(storyShotProblems(chapters.slice(0, 4)), []);
});

test('a plan is refused for its shots by chapterProblems, the same lines', () => {
  const plan = { chapters: [{ key: 'a', title: 'A', refs: [], shots: [shot('x'), shot('x')] }] };
  assert.match(chapterProblems(plan).join('\n'), /chapter 1: shot "x" is used twice/);
});

test('a PR story is served without shots, whatever its chapters.json says', () => {
  const dir = tmp('shots-pr');
  githubStory(dir);
  const file = path.join(dir, 'chapters.json');
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  plan.chapters[0].shots = [shot('form')];
  writeFileSync(file, JSON.stringify(plan));
  const store = {
    home: tmp('shots-home'),
    readState: <T>(_id: string, _name: string, fallback: T) => fallback,
  };
  const served = storyData(store, 'acme-widgets-7', dir);
  assert.ok(served.chapters.length >= 2, 'the chapters are served');
  assert.equal(
    served.chapters.some((chapter) => 'shots' in chapter),
    false,
  );
});

test('readShot refuses a shots/ folder that is a link to another folder', () => {
  const dir = tmp('shots');
  const outside = tmp('shots-out');
  writeFileSync(path.join(outside, 'secret.png'), pngBytes(8, 8));
  symlinkSync(outside, shotsDir(dir));
  assert.equal(readShot(dir, 'secret.png'), null);
});

test('a shot whose refs is not a list is a problem line, not a throw', () => {
  const lines = chapterShotProblems({ shots: [shot('x', { refs: 'line' })] } as never, 1);
  assert.match(lines.join('\n'), /shot "x" refs must be a list/);
});
