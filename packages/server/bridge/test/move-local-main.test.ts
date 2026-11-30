import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';

// scripts/lib/move-local-main.sh is the end of a batch deploy: local main moves to the tip and the main checkout ends on branch main.
// This runs the real function against a temp repo, the way go_live does (checkout detached at the tip first).

const LIB = fileURLToPath(new URL('../../../../scripts/lib/move-local-main.sh', import.meta.url));

function moveLocalMain(main: string, tip: string): string {
  const script = `set -euo pipefail; say() { echo "say: $*"; }; MAIN='${main}' TIP='${tip}'; . '${LIB}'; move_local_main; echo "NOTE=$MAIN_NOTE"`;
  return execFileSync('bash', ['-c', script], { encoding: 'utf8' });
}

function commit(repo: string, name: string): string {
  writeFileSync(path.join(repo, name), name);
  git(repo, 'add', name);
  git(repo, 'commit', '-q', '-m', name);
  return git(repo, 'rev-parse', 'HEAD');
}

test('a batch deploy ends on branch main at the tip, and a second one from there works', () => {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  for (const name of ['a.txt', 'b.txt']) {
    // the deploy's switch_main detaches, the picks land, then the function runs
    git(repo, 'switch', '-q', '--detach');
    const tip = commit(repo, name);
    const out = moveLocalMain(repo, tip);
    assert.equal(git(repo, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), tip);
    assert.equal(git(repo, 'rev-parse', 'main'), tip);
    assert.match(out, /checkout is on branch main/);
    assert.match(out, /NOTE=local main ff, checkout on main/);
  }
});

test('a tip that does not descend from main leaves main alone and the checkout detached', () => {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  const base = git(repo, 'rev-parse', 'HEAD~1');
  commit(repo, 'on-main.txt');
  git(repo, 'switch', '-q', '--detach', base);
  const tip = commit(repo, 'other.txt');
  const out = moveLocalMain(repo, tip);
  assert.equal(git(repo, 'branch', '--show-current'), '');
  assert.match(out, /not an ancestor/);
});

function backOnMain(main: string, prev: string, startedOn: string): string {
  const script = `set -euo pipefail; say() { echo "say: $*"; }; MAIN='${main}'; . '${LIB}'; back_on_main '${prev}' '${startedOn}'`;
  return execFileSync('bash', ['-c', script], { encoding: 'utf8' });
}

test('a batch deploy that fails after the switch from main ends on main at the old sha', () => {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  const prev = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '--detach');
  commit(repo, 'tip.txt'); // the switch to the tip, then recovery detaches at prev
  git(repo, 'switch', '-q', '--detach', prev);
  const out = backOnMain(repo, prev, 'main');
  assert.equal(git(repo, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), prev);
  assert.match(out, /back on branch main/);
});

test('a failed batch deploy stays detached when it started detached or main moved', () => {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  const prev = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '--detach');
  backOnMain(repo, prev, '');
  assert.equal(git(repo, 'branch', '--show-current'), '');
  const moved = commit(repo, 'moved.txt');
  git(repo, 'branch', '-f', 'main', moved);
  git(repo, 'switch', '-q', '--detach', prev);
  backOnMain(repo, prev, 'main');
  assert.equal(git(repo, 'branch', '--show-current'), '');
});
