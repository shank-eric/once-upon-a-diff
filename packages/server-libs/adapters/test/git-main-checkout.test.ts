import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { isMainCheckout, linkedWorktrees } from '../src/git/index.ts';

test('isMainCheckout: a repo’s own folder (and a folder in it) is the main checkout, a linked worktree and a non-repo are not', () => {
  const repo = worktreeFixture();
  const linked = repo.add('feat/x');
  mkdirSync(path.join(repo.main, 'src'));
  mkdirSync(path.join(linked, 'src'));
  assert.equal(isMainCheckout(repo.main), true);
  assert.equal(isMainCheckout(path.join(repo.main, 'src')), true);
  assert.equal(isMainCheckout(linked), false);
  assert.equal(isMainCheckout(path.join(linked, 'src')), false);
  assert.equal(isMainCheckout(tmp('not-a-repo')), false);
  assert.equal(isMainCheckout(path.join(repo.base, 'gone')), false);
});

test('linkedWorktrees: a worktree list without its first entry, the main checkout', () => {
  const list = [{ path: '/d/w' }, { path: '/d/w-worktrees/a' }, { path: '/d/w-worktrees/b' }];
  assert.deepEqual(linkedWorktrees(list), [list[1], list[2]]);
  assert.deepEqual(linkedWorktrees([]), []);
});
