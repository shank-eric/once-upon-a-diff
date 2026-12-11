import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import {
  gitDirOf,
  headRefOf,
  liveCheckoutOf,
  requireGitDir,
  requireWorktree,
} from '../src/git-dir.ts';
import { seenCheckout } from '@once-upon-a-diff/foundation/repos';
import { homeDir } from '@once-upon-a-diff/foundation/settings';
import { createLocalStory } from '../src/local-story.ts';
import { refreshLocal } from '../src/local-diff.ts';
import type { LocalMeta } from '../src/types.ts';

test('a story over HEAD follows refs/heads/<branch> once its worktree is gone, and the verbs that need the worktree refuse', () => {
  const fixture = worktreeFixture();
  const worktree = fixture.add('feat/x');
  fixture.commit(worktree, 'one');
  const made = createLocalStory({ home: tmp('git-dir-home'), repo: worktree, base: 'main' });
  const meta = JSON.parse(readFileSync(path.join(made.dir, 'meta.json'), 'utf8')) as LocalMeta;
  assert.equal(gitDirOf(meta), worktree, 'the worktree while it is there');
  assert.equal(headRefOf(meta), 'HEAD');
  git(fixture.main, 'worktree', 'remove', '--force', worktree);
  assert.equal(gitDirOf(meta), fixture.main);
  assert.equal(headRefOf(meta), 'refs/heads/feat/x');
  assert.throws(() => requireWorktree('s', meta), /worktree .* is gone: dispatch the card again/);
  assert.equal(requireGitDir('s', meta), fixture.main);
  assert.throws(
    () => requireGitDir('s', { ...meta, checkout: '/nowhere/at/all' }),
    /checkout \/nowhere\/at\/all is gone: run `once-upon wait --repo acme\/widgets`/,
  );
  // refreshing reads the branch through the main checkout, not main's HEAD
  git(fixture.main, 'checkout', '-q', 'feat/x');
  fixture.commit(fixture.main, 'two', 2);
  git(fixture.main, 'checkout', '-q', 'main');
  const next = refreshLocal(made.dir, meta);
  assert.equal(next.head_oid, git(fixture.main, 'rev-parse', 'feat/x').trim());
});

test('the refusal names a fix that works: wait --repo records the checkout, then the story reads through it', () => {
  const fixture = worktreeFixture();
  const worktree = fixture.add('feat/y');
  fixture.commit(worktree, 'one');
  const made = createLocalStory({ home: tmp('git-dir-home2'), repo: worktree, base: 'main' });
  const told = JSON.parse(readFileSync(path.join(made.dir, 'meta.json'), 'utf8')) as LocalMeta;
  git(fixture.main, 'worktree', 'remove', '--force', worktree);
  const meta = { ...told, checkout: '/nowhere/at/all' };
  assert.throws(() => requireGitDir('s', meta), /once-upon wait --repo acme\/widgets/);
  seenCheckout(homeDir(), meta.repo, fixture.main); // what `once-upon wait --repo acme/widgets` writes
  assert.equal(requireGitDir('s', meta), fixture.main);
  assert.equal(gitDirOf(meta), fixture.main);
});

test('a folder left at the worktree path is not a worktree: reads go to the main checkout; a dead path is never noted', () => {
  const fixture = worktreeFixture();
  const worktree = fixture.add('feat/z');
  fixture.commit(worktree, 'one');
  const made = createLocalStory({ home: tmp('git-dir-home3'), repo: worktree, base: 'main' });
  const meta = JSON.parse(readFileSync(path.join(made.dir, 'meta.json'), 'utf8')) as LocalMeta;
  assert.equal(liveCheckoutOf(meta), fixture.main);
  git(fixture.main, 'worktree', 'remove', '--force', worktree);
  mkdirSync(worktree, { recursive: true }); // untracked leftovers
  assert.equal(gitDirOf(meta), fixture.main);
  assert.equal(headRefOf(meta), 'refs/heads/feat/z');
  const gone = { ...meta, checkout: '/nowhere/at/all' };
  assert.equal(liveCheckoutOf(gone), null, 'neither a dead checkout nor a dead worktree is noted');
});
