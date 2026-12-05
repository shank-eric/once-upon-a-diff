import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settled, BoardNeverIdleError } from './fixtures/board-worlds/settled.ts';

test('settled returns the board once idle drains and two builds match', async () => {
  let builds = 0;
  const board = {
    idle: async () => true,
    refresh: () => {},
    snapshot: async () => ({ n: Math.min(++builds, 2) }),
  };
  assert.deepEqual(await settled(board), { n: 2 });
});

test('settled throws a named error when idle gives up at its cap', async () => {
  const board = {
    idle: async () => false,
    refresh: () => {},
    snapshot: async () => ({}),
  };
  await assert.rejects(settled(board), BoardNeverIdleError);
});
