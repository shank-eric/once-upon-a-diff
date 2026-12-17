/* Landing a card moves its branch's notes file into <worktrees>/notes-archive/; no notes file is fine. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { seenCheckout } from '@once-upon-a-diff/foundation/repos';
import { registerRuns } from './helpers.ts';
import { BacklogStore } from '../src/queues/backlog/index.ts';

const worktreesIn = (name: string): string => {
  const trees = path.join(tmp(name), 'acme-worktrees');
  mkdirSync(trees);
  return trees;
};

function landable(branch: string, trees: string) {
  const store = new BacklogStore(tmp('land-notes-home'));
  const card = store.add({ title: 'work', repo: 'acme/widgets' });
  store.start(card.id, { branch, repo: 'acme/widgets' });
  store.link(card.id, { worktree: path.join(trees, branch.replace('/', '-')) });
  return { store, id: card.id };
}

test('landing moves <branch>.notes.md into notes-archive/ and leaves other files', () => {
  const trees = worktreesIn('land-notes-trees');
  writeFileSync(path.join(trees, 'feat-x.notes.md'), 'notes');
  writeFileSync(path.join(trees, 'check-feat-x.notes.md'), 'plan check');
  writeFileSync(path.join(trees, 'other.notes.md'), 'keep');
  const { store, id } = landable('feat/x', trees);
  store.done(id);
  assert.equal(existsSync(path.join(trees, 'check-feat-x.notes.md')), false);
  assert.equal(existsSync(path.join(trees, 'notes-archive', 'check-feat-x.notes.md')), true);
  assert.equal(existsSync(path.join(trees, 'feat-x.notes.md')), false);
  assert.equal(existsSync(path.join(trees, 'notes-archive', 'feat-x.notes.md')), true);
  assert.equal(existsSync(path.join(trees, 'other.notes.md')), true);
});

test('landing a card with no notes file, or no worktree link, lands fine', () => {
  const trees = worktreesIn('land-notes-none');
  mkdirSync(trees, { recursive: true });
  const { store, id } = landable('feat-y', trees);
  assert.equal(store.done(id).state, 'started');
  assert.equal(existsSync(path.join(trees, 'notes-archive')), false);
  const bare = new BacklogStore(tmp('land-notes-bare'));
  const card = bare.add({ title: 'w', repo: 'acme/widgets' });
  bare.start(card.id, { branch: 'feat-z', repo: 'acme/widgets' });
  bare.done(card.id);
});

test('an archived file of the same name is never overwritten', () => {
  const trees = worktreesIn('land-notes-same');
  mkdirSync(path.join(trees, 'notes-archive'));
  writeFileSync(path.join(trees, 'notes-archive', 'b.notes.md'), 'OLD');
  writeFileSync(path.join(trees, 'b.notes.md'), 'NEW');
  const { store, id } = landable('b', trees);
  store.done(id);
  const kept = readdirSync(path.join(trees, 'notes-archive')).sort();
  assert.equal(kept.length, 2);
  assert.equal(readFileSync(path.join(trees, 'notes-archive', 'b.notes.md'), 'utf8'), 'OLD');
  const dated = kept.find((name) => name !== 'b.notes.md') ?? '';
  assert.match(dated, /^b\.\d{4}-\d{2}-\d{2}\.notes\.md$/);
  assert.equal(readFileSync(path.join(trees, 'notes-archive', dated), 'utf8'), 'NEW');
});

test('a notes file an open card names stays', () => {
  const trees = worktreesIn('land-notes-card');
  writeFileSync(path.join(trees, 'b.notes.md'), 'n');
  const { store, id } = landable('b', trees);
  store.add({ title: 'follow-up', note: 'build from b.notes.md', repo: 'acme/widgets' });
  store.done(id);
  assert.equal(existsSync(path.join(trees, 'b.notes.md')), true);
});

test('a notes file an open run still uses stays', () => {
  const trees = worktreesIn('land-notes-run');
  writeFileSync(path.join(trees, 'b.notes.md'), 'n');
  const home = tmp('land-notes-run-home');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'work', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'b', repo: 'acme/widgets' });
  store.link(card.id, { worktree: path.join(trees, 'b') });
  registerRuns(home, {
    sid: 'abcdef01',
    name: 'fix-b',
    kind: 'author',
    card: card.id,
    branch: 'b',
    started: new Date(),
  });
  store.done(card.id);
  assert.equal(existsSync(path.join(trees, 'b.notes.md')), true);
});

test('a card linked to a main checkout archives nothing and creates no notes-archive/', () => {
  const parent = tmp('land-notes-main');
  writeFileSync(path.join(parent, 'b.notes.md'), 'n');
  const { store, id } = landable('b', parent);
  store.done(id);
  assert.equal(existsSync(path.join(parent, 'b.notes.md')), true);
  assert.equal(existsSync(path.join(parent, 'notes-archive')), false);
});

test('a card whose Clean up cleared its link still archives its notes, found from the repo checkout', () => {
  const parent = tmp('land-notes-unlinked');
  const checkout = path.join(parent, 'widgets');
  const trees = path.join(parent, 'widgets-worktrees');
  mkdirSync(checkout);
  mkdirSync(trees);
  writeFileSync(path.join(trees, 'b.notes.md'), 'n');
  const home = tmp('land-notes-unlinked-home');
  seenCheckout(home, 'acme/widgets', checkout);
  const store = new BacklogStore(home);
  const card = store.add({ title: 'work', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'b', repo: 'acme/widgets' });
  store.link(card.id, { worktree: path.join(trees, 'b') });
  store.unlink(card.id, path.join(trees, 'b'), 'clean-up');
  store.done(card.id);
  assert.equal(existsSync(path.join(trees, 'b.notes.md')), false);
  assert.equal(existsSync(path.join(trees, 'notes-archive', 'b.notes.md')), true);
});

test('a card linked to a main checkout archives nothing even when the repo checkout is known', () => {
  const parent = tmp('land-notes-main-known');
  const checkout = path.join(parent, 'widgets');
  const trees = path.join(parent, 'widgets-worktrees');
  mkdirSync(checkout);
  mkdirSync(trees);
  writeFileSync(path.join(trees, 'b.notes.md'), 'n');
  const home = tmp('land-notes-main-known-home');
  seenCheckout(home, 'acme/widgets', checkout);
  const store = new BacklogStore(home);
  const card = store.add({ title: 'work', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'b', repo: 'acme/widgets' });
  store.link(card.id, { worktree: checkout });
  store.done(card.id);
  assert.equal(existsSync(path.join(trees, 'b.notes.md')), true);
});
