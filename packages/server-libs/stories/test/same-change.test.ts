import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  changeFingerprint,
  commitRange,
  sameChange,
  sameCommitChange,
} from '../src/same-change.ts';

function makeLab() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ou-same-change-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        dir,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim();
  git('init', '-q', '-b', 'main');
  const write = (file: string, text: string) => writeFileSync(path.join(dir, file), text);
  const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  write('a.txt', body);
  write('yarn.lock', 'lock v1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  /** a commit on a branch cut from `from` that sets line n of a.txt (and the lockfile when given) */
  const commit = (from: string, line: number, text: string, lock?: string) => {
    git('checkout', '-q', '-B', `b${Math.random().toString(36).slice(2)}`, from);
    const lines = readFileSync(path.join(dir, 'a.txt'), 'utf8').split('\n');
    lines[line - 1] = text;
    write('a.txt', lines.join('\n'));
    if (lock) {
      write('yarn.lock', lock);
    }
    git('commit', '-q', '-am', text);
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, base, commit, write };
}

const same = (repo: ReturnType<typeof makeLab>, one: string, other: string) =>
  sameCommitChange(repo.dir, one, other);

test('a commit rebased onto a moved base is the same change; another line is not', () => {
  const lab = makeLab();
  const once = lab.commit(lab.base, 3, 'x');
  const moved = lab.commit(lab.base, 30, 'elsewhere');
  const rebased = lab.commit(moved, 3, 'x');
  assert.ok(same(lab, once, rebased));
  assert.ok(!same(lab, once, lab.commit(lab.base, 3, 'y')));
  assert.ok(!same(lab, once, moved));
});

test('a modified lockfile on both sides is let go; added, removed or one side only is not', () => {
  const lab = makeLab();
  const one = lab.commit(lab.base, 3, 'x', 'lock v2\n');
  assert.ok(same(lab, one, lab.commit(lab.base, 3, 'x', 'lock v3\n')));
  assert.ok(!same(lab, one, lab.commit(lab.base, 3, 'x')), 'one side leaves the lockfile alone');
  const lockOnly = lab.commit(lab.base, 3, 'line 3', 'lock v4\n');
  assert.ok(
    same(lab, lockOnly, lab.commit(lab.base, 3, 'line 3', 'lock v5\n')),
    'two lock-only commits',
  );
  lab.git('checkout', '-q', '-B', 'gone', lab.base);
  lab.git('rm', '-q', 'yarn.lock');
  lab.git('commit', '-q', '-m', 'drop lock');
  assert.ok(!same(lab, lockOnly, lab.git('rev-parse', 'HEAD')), 'removed is not modified');
});

test('lockOnlyIsSame: false gives a lock-only range no fingerprint, and leaves a range with code alone', () => {
  const lab = makeLab();
  const lockOnly = lab.commit(lab.base, 3, 'line 3', 'lock v6\n');
  const range = commitRange(lab.dir, lockOnly)!;
  assert.ok(changeFingerprint(lab.dir, range));
  assert.equal(changeFingerprint(lab.dir, range, { lockOnlyIsSame: false }), null);
  const mixed = commitRange(lab.dir, lab.commit(lab.base, 3, 'x', 'lock v7\n'))!;
  assert.ok(changeFingerprint(lab.dir, mixed, { lockOnlyIsSame: false }));
});

test('a hunk that moved under another @@ header is not the same change', () => {
  const lab = makeLab();
  lab.write('a.txt', 'function one() {\n  a;\n}\n\nfunction two() {\n  a;\n}\n');
  lab.git('commit', '-q', '-am', 'funcs');
  const funcs = lab.git('rev-parse', 'HEAD');
  const edit = (line: string) => {
    lab.git('checkout', '-q', '-B', `e${Math.random().toString(36).slice(2)}`, funcs);
    lab.write('a.txt', `function one() {\n  ${line};\n}\n\nfunction two() {\n  a;\n}\n`);
    lab.git('commit', '-q', '-am', 'e');
    return lab.git('rev-parse', 'HEAD');
  };
  const first = edit('b');
  lab.git('checkout', '-q', '-B', 'o', funcs);
  lab.write('a.txt', 'function one() {\n  a;\n}\n\nfunction two() {\n  b;\n}\n');
  lab.git('commit', '-q', '-am', 'e');
  assert.ok(!same(lab, first, lab.git('rev-parse', 'HEAD')));
});

test('empty and merge commits, and unreadable ones, are never the same as another', () => {
  const lab = makeLab();
  lab.git('checkout', '-q', '-B', 'em', lab.base);
  lab.git('commit', '-q', '--allow-empty', '-m', 'one');
  const first = lab.git('rev-parse', 'HEAD');
  lab.git('commit', '-q', '--allow-empty', '-m', 'two');
  const second = lab.git('rev-parse', 'HEAD');
  assert.ok(!same(lab, first, second));
  assert.ok(same(lab, first, first), 'a commit is the same as itself');
  const side = lab.commit(lab.base, 5, 's');
  lab.git('checkout', '-q', '-B', 'mg', second);
  lab.git('merge', '-q', '--no-ff', '-m', 'merge', side);
  const merge = lab.git('rev-parse', 'HEAD');
  assert.equal(commitRange(lab.dir, merge), null);
  assert.ok(!same(lab, merge, second));
  assert.ok(!sameChange(lab.dir, { base: 'nope', head: 'x1' }, { base: 'nope', head: 'x2' }));
  assert.ok(!same(lab, 'deadbeef', 'cafef00d'));
});
