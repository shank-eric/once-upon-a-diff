import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs, { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { cachedJsonReads } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { Board, noPrWatcher } from '../src/board/index.ts';

/** The spies here watch this thread, so the board builds on it (`worker: false`): with the worker on, the reads and git calls happen in the worker thread. */
function boardWithStories(count: number) {
  const home = tmp('board-works-cache');
  for (let i = 0; i < count; i++) {
    localStory(home, `local-${i}`, checkoutOf(`w${i}`, 'feat/x'), 'feat/x');
  }
  return {
    home,
    board: new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
      worker: false,
    }),
  };
}

/** Runs `body` while counting every sync git the process starts. */
async function countingSyncGit(body: () => Promise<void>): Promise<number> {
  const real = childProcess.execFileSync;
  let spawned = 0;
  (childProcess as { execFileSync: unknown }).execFileSync = (...args: unknown[]) => {
    if (args[0] === 'git') {
      spawned += 1;
    }
    return (real as (...rest: unknown[]) => unknown)(...args);
  };
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    (childProcess as { execFileSync: unknown }).execFileSync = real;
    syncBuiltinESMExports();
  }
  return spawned;
}

test('a build over stories whose repo lookup is unknown runs no sync git', async () => {
  const { board } = boardWithStories(4);
  const spawned = await countingSyncGit(async () => {
    await board.rebuild();
  });
  assert.equal(spawned, 0);
});

test('a local story gets its repo from its checkout git config on the first build, with no git process', async () => {
  const home = tmp('board-works-cache');
  const checkout = checkoutOf('later', 'feat/x');
  localStory(home, 'local-later', checkout, 'feat/x');
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home));
  const data = await board.rebuild();
  assert.ok(JSON.stringify(data).includes('acme/later'));
});

test('a second build over unchanged story files reads none of the cached JSON again', async () => {
  const { board } = boardWithStories(6);
  await board.rebuild();
  const before = cachedJsonReads.count;
  assert.ok(before > 0, 'the first build read the story files');
  await board.rebuild();
  assert.equal(cachedJsonReads.count, before);
});

test('a second build reads none of the review, read, position or merged files again when unchanged', async () => {
  const { home, board } = boardWithStories(3);
  for (let i = 0; i < 3; i++) {
    const dir = path.join(home, 'state', `local-${i}`);
    mkdirSync(dir, { recursive: true });
    for (const name of ['review.json', 'read.json', 'position.json', 'merged.json']) {
      writeFileSync(path.join(dir, name), '{}');
    }
  }
  await board.rebuild();
  const stateReads: string[] = [];
  const real = fs.readFileSync;
  (fs as { readFileSync: unknown }).readFileSync = (file: unknown, ...rest: unknown[]) => {
    if (/(review|read|position|merged)\.json$/.test(String(file))) {
      stateReads.push(String(file));
    }
    return (real as (...args: unknown[]) => unknown)(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await board.rebuild();
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(stateReads, []);
});
