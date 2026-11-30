import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { cachedJsonReads } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { Board, noPrWatcher } from '../src/board/index.ts';

function boardWithStories(count: number) {
  const home = tmp('board-works-cache');
  for (let i = 0; i < count; i++) {
    localStory(home, `local-${i}`, checkoutOf(`w${i}`, 'feat/x'), 'feat/x');
  }
  return { home, board: new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home)) };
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
