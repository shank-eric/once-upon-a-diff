/* Doctor flags a loose file in the worktrees folder that is not a <branch>.notes.md. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { strayWorktreeFiles } from '../src/orchestration/bridge/doctor/card-checks.ts';

test('a stray file is listed; notes files, folders and no worktrees are not', () => {
  const trees = path.join(tmp('stray-trees'), 'widgets-worktrees');
  mkdirSync(trees);
  writeFileSync(path.join(trees, 'feat-x.notes.md'), 'n');
  writeFileSync(path.join(trees, 'codemod.py'), 'x');
  mkdirSync(path.join(trees, 'notes-archive'));
  writeFileSync(path.join(trees, 'notes-archive', 'old.log'), 'x');
  assert.deepEqual(strayWorktreeFiles([path.join(trees, 'feat-x'), null]), [
    path.join(trees, 'codemod.py'),
  ]);
  assert.deepEqual(strayWorktreeFiles([null]), []);
});

test('the folder next to a known checkout is scanned even when no card links to it', () => {
  const parent = tmp('stray-parent');
  const checkout = path.join(parent, 'widgets');
  mkdirSync(`${checkout}-worktrees`);
  writeFileSync(path.join(`${checkout}-worktrees`, 'run.log'), 'x');
  assert.deepEqual(strayWorktreeFiles([], [checkout]), [
    path.join(`${checkout}-worktrees`, 'run.log'),
  ]);
});

test("a main checkout's parent is never scanned, and dotfiles are skipped", () => {
  const parent = tmp('stray-main');
  writeFileSync(path.join(parent, 'notes.zip'), 'x');
  const trees = path.join(parent, 'widgets-worktrees');
  mkdirSync(trees);
  writeFileSync(path.join(trees, '.DS_Store'), 'x');
  writeFileSync(path.join(trees, 'run.log'), 'x');
  assert.deepEqual(strayWorktreeFiles([path.join(parent, 'widgets')]), []);
  assert.deepEqual(strayWorktreeFiles([path.join(trees, 'feat')]), [path.join(trees, 'run.log')]);
});
