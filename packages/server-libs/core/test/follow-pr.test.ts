/*
 * prMatchOf: does a branch's PR carry the change a local story was told over? Compared by each file's +/- lines, so a rebase
 * (new commit ids, same patches) matches; so does one that moves the hunks; the same change in another function differs; a
 * lockfile is let go only when both sides modify it; any other change, package.json included, differs. remapRefs moves a
 * story's refs to where a rebase put the lines. Real git repos, no bridge.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { prMatchOf, remapRefs } from '../src/features/review/follow-pr.ts';

const lines = (name: string) =>
  Array.from({ length: 12 }, (_, index) => `${name}${index}`).join('\n') + '\n';

/** A repo on `main` with package.json, src.txt and (when `lock`) a yarn.lock, all twelve lines long. */
function world(lock: boolean) {
  const repo = tmp('follow');
  git(repo, 'init', '-q', '-b', 'main');
  const write = (file: string, text: string) => writeFileSync(path.join(repo, file), text);
  write('package.json', lines('dep'));
  write('src.txt', lines('src'));
  if (lock) {
    write('yarn.lock', lines('lock'));
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const commit = (message: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      write(file, text);
    }
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const rev = (ref: string) => git(repo, 'rev-parse', ref);
  return { repo, commit, rev, base: rev('HEAD') };
}

/** src.txt with its first line changed to `first` */
const srcWith = (first: string) => lines('src').replace('src0', first);
const lockWith = (first: string) => lines('lock').replace('lock0', first);

test('prMatchOf: the same head is the same, with no git read', () => {
  const head = 'a'.repeat(40);
  assert.equal(
    prMatchOf('/nowhere', { base: 'b'.repeat(40), head }, { base: 'c'.repeat(40), head }),
    'same',
  );
});

test('prMatchOf: a rebase onto a moved base (new commit ids, same patches) matches', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change src', { 'src.txt': srcWith('changed') });
  git(repo, 'checkout', '-q', 'main');
  const moved = commit('main moves', { 'package.json': lines('dep').replace('dep11', 'newer') });
  git(repo, 'checkout', '-q', 'story');
  git(repo, 'rebase', '-q', 'main');
  assert.notEqual(rev('HEAD'), told);
  assert.equal(
    prMatchOf(repo, { base, head: told }, { base: moved, head: rev('HEAD') }),
    'rebased',
  );
});

test('prMatchOf: a lockfile both sides modify is not compared', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('src and lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('one'),
  });
  git(repo, 'checkout', '-q', '-b', 'pr', 'main');
  const pr = commit('src and another lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('another'),
  });
  assert.equal(prMatchOf(repo, { base, head: told }, { base: rev('main'), head: pr }), 'rebased');
});

test('prMatchOf: a lockfile added on one side differs', () => {
  const { repo, commit, base } = world(false);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('src and a new lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('one'),
  });
  // the PR's base already has a lockfile, which the PR modifies: created on one side, modified on the other
  git(repo, 'checkout', '-q', 'main');
  const moved = commit('main gets a lock', { 'yarn.lock': lockWith('one') });
  git(repo, 'checkout', '-q', '-b', 'pr');
  const pr = commit('src and lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('two'),
  });
  assert.equal(prMatchOf(repo, { base, head: told }, { base: moved, head: pr }), 'differs');
});

test('prMatchOf: a lockfile only the PR changes differs', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('src only', { 'src.txt': srcWith('changed') });
  git(repo, 'checkout', '-q', '-b', 'pr', 'main');
  const pr = commit('src and lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('two'),
  });
  assert.equal(prMatchOf(repo, { base, head: told }, { base: rev('main'), head: pr }), 'differs');
});

test('prMatchOf: a package.json change the story was not told over differs, lockfile or not', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('src and lock', {
    'src.txt': srcWith('changed'),
    'yarn.lock': lockWith('one'),
  });
  git(repo, 'checkout', '-q', '-b', 'pr', 'main');
  const pr = commit('src, manifest and lock', {
    'src.txt': srcWith('changed'),
    'package.json': lines('dep').replace('dep0', 'bumped'),
    'yarn.lock': lockWith('one'),
  });
  assert.equal(prMatchOf(repo, { base, head: told }, { base: rev('main'), head: pr }), 'differs');
});

test('prMatchOf: a source file that differs differs', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change src', { 'src.txt': srcWith('changed') });
  git(repo, 'checkout', '-q', '-b', 'pr', 'main');
  const pr = commit('change src otherwise', { 'src.txt': srcWith('changed again') });
  assert.equal(prMatchOf(repo, { base, head: told }, { base: rev('main'), head: pr }), 'differs');
});

test('prMatchOf: a commit git does not have is null', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change src', { 'src.txt': srcWith('changed') });
  assert.equal(
    prMatchOf(repo, { base, head: told }, { base: rev('main'), head: 'f'.repeat(40) }),
    null,
  );
});

/** a file of two functions (at column 0, so git names the hunk's function), each with the same indented lines */
const twoFunctions = (): string =>
  ['fnA', ...Array(10).fill('  x'), 'fnB', ...Array(10).fill('  x')].join('\n') + '\n';

/** twoFunctions() with the `index`th line (0 based) changed to `  y` */
const changedAt = (index: number): string =>
  twoFunctions()
    .split('\n')
    .map((line, row) => (row === index ? '  y' : line))
    .join('\n');

test('prMatchOf: the same added line in another function differs, though the +/- lines are equal', () => {
  const { repo, commit, rev } = world(true);
  commit('two functions', { 'fns.txt': twoFunctions() });
  const start = rev('HEAD');
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change in fnA', { 'fns.txt': changedAt(5) });
  git(repo, 'checkout', '-q', '-b', 'pr', start);
  const pr = commit('change in fnB', { 'fns.txt': changedAt(16) });
  assert.equal(prMatchOf(repo, { base: start, head: told }, { base: start, head: pr }), 'differs');
});

test('prMatchOf: a change whose hunk moved (lines added above it upstream) is still the same change', () => {
  const { repo, commit, rev } = world(true);
  commit('two functions', { 'fns.txt': twoFunctions() });
  const start = rev('HEAD');
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change in fnB', { 'fns.txt': changedAt(16) });
  git(repo, 'checkout', '-q', '-b', 'pr', start);
  commit('upstream adds above', { 'fns.txt': 'fnTop\n  top\n' + twoFunctions() });
  const moved = rev('HEAD');
  const pr = commit('change in fnB, further down', {
    'fns.txt': 'fnTop\n  top\n' + changedAt(16),
  });
  assert.equal(prMatchOf(repo, { base: start, head: told }, { base: moved, head: pr }), 'rebased');
});

/** a plan whose chapter has one ref */
const planOf = (side: string, start: number, end: number) => ({
  chapters: [{ refs: [{ id: 'r1', path: 'fns.txt', side, start, end }] }],
});

test('remapRefs: refs move by the lines a rebase put above their hunk, on both sides', () => {
  const { repo, commit, rev } = world(true);
  commit('two functions', { 'fns.txt': twoFunctions() });
  const start = rev('HEAD');
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('change in fnB', { 'fns.txt': changedAt(16) });
  git(repo, 'checkout', '-q', '-b', 'pr', start);
  commit('upstream adds above', { 'fns.txt': 'fnTop\n  top\n' + twoFunctions() });
  const moved = rev('HEAD');
  const pr = commit('change in fnB, further down', {
    'fns.txt': 'fnTop\n  top\n' + changedAt(16),
  });
  // the changed line is line 17 (1 based) in the story's diff, 19 in the PR's; the context lines move with it
  const added = planOf('R', 17, 17);
  const removed = planOf('L', 17, 17);
  const around = planOf('R', 14, 20);
  for (const plan of [added, removed, around]) {
    remapRefs(repo, { base: start, head: told }, { base: moved, head: pr }, plan);
  }
  assert.deepEqual(added.chapters[0].refs[0], {
    id: 'r1',
    path: 'fns.txt',
    side: 'R',
    start: 19,
    end: 19,
  });
  assert.deepEqual(removed.chapters[0].refs[0], {
    id: 'r1',
    path: 'fns.txt',
    side: 'L',
    start: 19,
    end: 19,
  });
  assert.deepEqual([around.chapters[0].refs[0].start, around.chapters[0].refs[0].end], [16, 22]);
});

test('remapRefs: a file the two ranges do not change alike keeps its refs', () => {
  const { repo, commit, rev, base } = world(true);
  git(repo, 'checkout', '-q', '-b', 'story');
  const told = commit('lock', { 'yarn.lock': lockWith('one') });
  git(repo, 'checkout', '-q', '-b', 'pr', 'main');
  const pr = commit('another lock', { 'yarn.lock': lockWith('another').replace('lock5', 'x') });
  const plan = {
    chapters: [{ refs: [{ id: 'r1', path: 'yarn.lock', side: 'R', start: 1, end: 1 }] }],
  };
  remapRefs(repo, { base, head: told }, { base: rev('main'), head: pr }, plan);
  assert.equal(plan.chapters[0].refs[0].start, 1);
});
