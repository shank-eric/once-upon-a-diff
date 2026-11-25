import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmp, startBridge, git } from './helpers.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import type { SinceReadView, StoryData } from '@once-upon-a-diff/contracts/types';

/** main with m.txt, and a branch `feature` with one commit that adds f.txt, a story told at it and read there. */
async function readAtFirstHead() {
  const home = tmp('home');
  const repo = tmp('repo');
  const file = (name: string, text: string) => writeFileSync(path.join(repo, name), text);
  git(repo, 'init', '-q', '-b', 'main');
  file('m.txt', 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'main one');
  git(repo, 'checkout', '-q', '-b', 'feature');
  file('f.txt', 'a\nb\nc\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'feature');
  const made = createLocalStory({ home, repo, base: 'main', head: 'HEAD', id: 'local-since' });
  const bridge = await startBridge({ home });
  const story = (await bridge.call<StoryData>('GET', `/api/stories/${made.id}`)).body;
  await bridge.call('POST', `/api/stories/${made.id}/read`, {
    chapter: story.chapters[0].key,
    step: 1,
    reason: 'time',
  });
  const since = async () =>
    (await bridge.call<SinceReadView>('GET', `/api/stories/${made.id}/since`)).body;
  return { home, dir: made.dir, repo, file, since, bridge, head: git(repo, 'rev-parse', 'HEAD') };
}

test('since you read it shows only the fix after a rebase onto a newer main', async () => {
  const { repo, file, since, bridge, head } = await readAtFirstHead();
  try {
    const same = await since();
    assert.deepEqual([same.available, same.files.length, same.from], [true, 0, head]);

    git(repo, 'checkout', '-q', 'main');
    file('m2.txt', 'main two\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'main two');
    git(repo, 'checkout', '-q', 'feature');
    git(repo, 'rebase', '-q', 'main');
    file('f.txt', 'a\nB\nc\n');
    git(repo, 'commit', '-q', '-am', 'fix');

    const view = await since();
    assert.equal(view.available, true);
    assert.equal(view.from, head);
    assert.notEqual(view.to, head);
    assert.deepEqual(
      view.files.map((entry) => entry.rel),
      ['f.txt'],
      "main's new commit is not part of it",
    );
    assert.deepEqual([view.files[0].stats.added, view.files[0].stats.removed], [1, 1]);
    assert.deepEqual(view.files[0].hunks[0].lines, [' a', '-b', '+B', ' c']);
  } finally {
    await bridge.close();
  }
});

test('since you read it says nothing is available when the rebase conflicted', async () => {
  const { repo, file, since, bridge, head } = await readAtFirstHead();
  try {
    git(repo, 'checkout', '-q', 'main');
    file('f.txt', 'main wrote this\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'main f');
    git(repo, 'checkout', '-q', 'feature');
    try {
      git(repo, 'rebase', '-q', 'main');
    } catch {
      // the conflict is the point
    }
    file('f.txt', 'resolved\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'core.editor=true', 'rebase', '--continue');
    const view = await since();
    assert.equal(view.available, false);
    assert.deepEqual(view.files, []);
    assert.match(view.command ?? '', /^git range-diff /);
    assert.equal(view.from, head);
  } finally {
    await bridge.close();
  }
});

/** The first file called `name` under a folder. */
function findFile(dir: string, name: string): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory() && entry.name === name) {
      return full;
    }
    const found = entry.isDirectory() ? findFile(full, name) : null;
    if (found) {
      return found;
    }
  }
  return null;
}

test('a read with no base_sha after a rebase and retell shows only the fix, not main', async () => {
  const { home, dir, repo, file, since, bridge, head } = await readAtFirstHead();
  try {
    git(repo, 'checkout', '-q', 'main');
    file('m2.txt', 'main two\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'main two');
    git(repo, 'checkout', '-q', 'feature');
    git(repo, 'rebase', '-q', 'main');
    file('f.txt', 'a\nB\nc\n');
    git(repo, 'commit', '-q', '-am', 'fix');
    // the retell moved the told range to the new base and head, and this read is an old one that kept no base
    const readFile = findFile(home, 'read.json') as string;
    const reads = JSON.parse(readFileSync(readFile, 'utf8'));
    for (const read of Object.values<{ base_sha?: string }>(reads)) {
      delete read.base_sha;
    }
    writeFileSync(readFile, JSON.stringify(reads));
    const metaFile = path.join(dir, 'meta.json');
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    meta.told_base_oid = git(repo, 'rev-parse', 'main');
    meta.told_head_oid = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(metaFile, JSON.stringify(meta));

    const view = await since();
    assert.equal(view.available, true);
    assert.equal(view.from, head);
    assert.deepEqual(
      view.files.map((entry) => entry.rel),
      ['f.txt'],
      "main's new commit is not part of it",
    );
  } finally {
    await bridge.close();
  }
});
