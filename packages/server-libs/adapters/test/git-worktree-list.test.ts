import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorktreeEntries } from '../src/git/index.ts';

test('parseWorktreeEntries reads head, branch, detached, locked and prunable', () => {
  const text = [
    'worktree /d/widgets',
    'HEAD aaaa',
    'branch refs/heads/main',
    '',
    'worktree /d/widgets-worktrees/a',
    'HEAD bbbb',
    'branch refs/heads/feat/a',
    'locked because',
    '',
    'worktree /d/widgets-worktrees/split',
    'HEAD cccc',
    'detached',
    '',
    'worktree /d/widgets-worktrees/gone',
    'HEAD dddd',
    'branch refs/heads/gone',
    'prunable gitdir file points to non-existent location',
    '',
  ].join('\n');
  const [main, linked, split, gone] = parseWorktreeEntries(text);
  assert.deepEqual([main.path, main.branch, main.detached], ['/d/widgets', 'main', false]);
  assert.deepEqual([linked.branch, linked.locked, linked.head], ['feat/a', true, 'bbbb']);
  assert.deepEqual([split.branch, split.detached], [null, true]);
  assert.equal(gone.prunable, 'gitdir file points to non-existent location');
});
