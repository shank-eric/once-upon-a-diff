// A rebuild's plan has no `shots`: publishing it again keeps the shots of a chapter with the same key (local-story.ts carryShots),
// so the next `story shoot` shoots again only a chapter whose files changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { localRepo } from '@once-upon-a-diff/test-kit/git';
import type { Plan } from '../src/chapters.ts';
import { createLocalStory } from '../src/local-story.ts';

const shot = {
  id: 's1',
  file: 'one-s1.png',
  caption: 'c',
  source: 'mocks',
  width: 1,
  height: 1,
  at: 'a'.repeat(40),
};
const told = (shots?: unknown[]) => ({
  chapters: [
    {
      key: 'one',
      title: 'One',
      files: ['gone.txt', 'lib/two.js', 'one.txt'],
      narrative: 'All.',
      hunks: ['h2', 'h3'],
      ...(shots ? { shots } : {}),
    },
  ],
});

const putShotFile = (dir: string, file: string) => {
  mkdirSync(path.join(dir, 'shots'), { recursive: true });
  writeFileSync(path.join(dir, 'shots', file), pngBytes(10, 10));
};

test('createLocalStory: a rebuilt plan without shots keeps the published chapter shots, in both copies', () => {
  const home = tmp('home');
  const { repo, base } = localRepo();
  const chapters = path.join(tmp('carry'), 'chapters.json');
  writeJson(chapters, told());
  const first = createLocalStory({ home, repo, base, head: 'HEAD', chapters });
  putShotFile(first.dir, shot.file);
  writeJson(chapters, told([shot]));
  createLocalStory({ home, repo, base, head: 'HEAD', chapters, id: first.id });
  writeJson(chapters, told());
  createLocalStory({ home, repo, base, head: 'HEAD', chapters, id: first.id });
  for (const file of [chapters, path.join(first.dir, 'chapters.json')]) {
    const written = JSON.parse(readFileSync(file, 'utf8')) as Plan;
    assert.deepEqual(
      written.chapters![0].shots?.map((one) => one.id),
      ['s1'],
      file,
    );
  }
});

test('publishing refuses a chapter shot whose file is not in shots/', () => {
  const home = tmp('home');
  const { repo, base } = localRepo();
  const chapters = path.join(tmp('missing'), 'chapters.json');
  writeJson(chapters, told([shot]));
  assert.throws(
    () => createLocalStory({ home, repo, base, head: 'HEAD', chapters }),
    /shot "s1" has no file shots\/one-s1\.png/,
  );
});

test('publishing deletes the shots/ files no chapter names and keeps the named one', () => {
  const home = tmp('home');
  const { repo, base } = localRepo();
  const chapters = path.join(tmp('sweep'), 'chapters.json');
  writeJson(chapters, told());
  const first = createLocalStory({ home, repo, base, head: 'HEAD', chapters });
  putShotFile(first.dir, shot.file);
  putShotFile(first.dir, 'old-s9.png');
  writeJson(chapters, told([shot]));
  createLocalStory({ home, repo, base, head: 'HEAD', chapters, id: first.id });
  assert.ok(existsSync(path.join(first.dir, 'shots', shot.file)));
  assert.ok(!existsSync(path.join(first.dir, 'shots', 'old-s9.png')));
});
