// A run's checkout is the card's worktree only when it is a linked worktree: a repo's main checkout on the branch is not (W1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { worktreeOn } from '../src/features/runs/start-context.ts';

test('worktreeOn: a linked worktree on the branch is stored, the main checkout on the branch is not', () => {
  const repo = worktreeFixture();
  const linked = repo.add('feat/linked');
  assert.equal(worktreeOn(linked, 'feat/linked'), linked);
  git(repo.main, 'checkout', '-q', '-b', 'feat/in-main');
  assert.equal(worktreeOn(repo.main, 'feat/in-main'), null);
  assert.equal(worktreeOn(linked, 'feat/other'), null, 'another branch is still no match');
});
