import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';

// deploy-local.sh's recover and rollback call `switch_main X || switch_main X force`: a failing plain switch must return, not exit,
// so the force fallback runs. This runs the real functions (main_dirt .. switch_main, cut out of the script) against a temp repo.

const SCRIPT = fileURLToPath(new URL('../../../../scripts/deploy-local.sh', import.meta.url));
const EDIT = 'skills/once-upon/SKILL.md';

function run(main: string, sha: string, body: string) {
  const script = `set -uo pipefail
die() { echo "die: $*" >&2; exit 1; }; say() { echo "say: $*"; }
MAIN='${main}'; KNOWN_EDIT='${EDIT}'
eval "$(sed -n '/^main_dirt() {/,/^# Fast-forward mode/p' '${SCRIPT}')"
(set -e; ${body.replaceAll('SHA', sha)})
echo "end rc=$?"`;
  const env = { ...process.env, ONCE_UPON_HOME: mkdtempSync(path.join(tmpdir(), 'ou-home-')) };
  return spawnSync('bash', ['-c', script], { encoding: 'utf8', env });
}

function conflictedEdit(): { repo: string; target: string } {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  mkdirSync(path.join(repo, 'skills/once-upon'), { recursive: true });
  const write = (text: string, msg: string) => {
    writeFileSync(path.join(repo, EDIT), text);
    git(repo, 'add', EDIT);
    git(repo, 'commit', '-q', '-m', msg);
  };
  write('base\n', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '-c', 'side');
  write('side\n', 'side');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', 'main');
  write('main\n', 'main');
  spawnSync('git', ['-C', repo, 'merge', 'side'], { encoding: 'utf8' }); // conflicts on the edit
  git(repo, 'merge', '--quit'); // leaves status UU with no merge in progress, like a conflicted stash pop
  assert.match(git(repo, 'status', '--porcelain'), /^UU /);
  assert.notEqual(base, target);
  return { repo, target };
}

test('a stuck switch fails without force, returning so the fallback can run, and succeeds with force', () => {
  const { repo, target } = conflictedEdit();
  const plain = run(repo, target, 'switch_main SHA');
  assert.match(plain.stdout, /end rc=1/);
  assert.doesNotMatch(plain.stderr, /^die:/m);
  assert.notEqual(git(repo, 'rev-parse', 'HEAD'), target);

  const fallback = run(repo, target, 'switch_main SHA || switch_main SHA force');
  assert.match(fallback.stdout, /end rc=0/);
  assert.match(fallback.stdout, /force-switched/);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), target);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('a plain switch of a clean checkout still lands on the sha', () => {
  const { repo } = localRepo();
  const first = git(repo, 'rev-parse', 'HEAD~1');
  const out = run(repo, first, 'switch_main SHA');
  assert.match(out.stdout, /end rc=0/);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), first);
});

test('dirty checkout makes recover report failure without respawn', () => {
  const { repo, target } = conflictedEdit();
  writeFileSync(path.join(repo, 'other.txt'), 'extra dirt\n');
  git(repo, 'add', 'other.txt');
  for (const batch of ['1', '0']) {
    const script = `set -uo pipefail
die() { echo "die: $*" >&2; exit 1; }; say() { echo "say: $*"; }
MAIN='${repo}'; KNOWN_EDIT='${EDIT}'; BATCH=${batch}; PREV='${target}'; PREVS=prev; STARTED_ON=main; ROLLBACK_CMD=rb; SWITCHED=1
back_on_main() { :; }; restore_main() { return 1; }
rebuild_main() { echo REBUILT; }; respawn_bridge() { echo RESPAWNED; }
eval "$(sed -n '/^main_dirt() {/,/^# Fast-forward mode/p' '${SCRIPT}')"
eval "$(sed -n '/^recover() {/,/^}/p' '${SCRIPT}')"
(exit 3) || true
trap recover EXIT
exit 3`;
    const out = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(out.status, 3);
    assert.match(out.stderr, /automatic recovery failed/);
    assert.doesNotMatch(out.stdout, /REBUILT|RESPAWNED/);
  }
});

const BASE = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

function editRepo(): { repo: string; target: string } {
  const { repo } = localRepo();
  git(repo, 'branch', '-M', 'main');
  mkdirSync(path.join(repo, 'skills/once-upon'), { recursive: true });
  writeFileSync(path.join(repo, EDIT), BASE);
  git(repo, 'add', EDIT);
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'switch', '-q', '-c', 'side');
  writeFileSync(path.join(repo, 'other.txt'), 'x\n');
  git(repo, 'add', 'other.txt');
  git(repo, 'commit', '-q', '-m', 'other');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', 'main');
  return { repo, target };
}

test('the known edit survives a switch without touching the shared stash', () => {
  const { repo, target } = editRepo();
  writeFileSync(path.join(repo, EDIT), `${BASE}mine\n`);
  const out = run(repo, target, 'switch_main SHA');
  assert.match(out.stdout, /end rc=0/);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), target);
  assert.match(git(repo, 'diff', '--', EDIT), /\+mine/);
  assert.equal(git(repo, 'stash', 'list'), '');
});

test('a conflicting known edit leaves a patch file and a message, and the tree clean', () => {
  const { repo } = editRepo();
  git(repo, 'switch', '-q', '-c', 'conf');
  writeFileSync(path.join(repo, EDIT), `${BASE}theirs\n`);
  git(repo, 'commit', '-qam', 'theirs');
  const conf = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', 'main');
  writeFileSync(path.join(repo, EDIT), `${BASE}mine\n`);
  const out = run(repo, conf, 'switch_main SHA');
  assert.match(out.stdout, /end rc=0/);
  const found = /patch: (\S+deploy-carry\/\S+)/.exec(out.stdout);
  assert.ok(found, out.stdout);
  assert.match(readFileSync(found[1], 'utf8'), /\+mine/);
  assert.match(out.stdout, /conflicted/);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'stash', 'list'), '');
});

test('a failed force switch prints the saved patch path, kept under the once-upon home', () => {
  const { repo } = editRepo();
  writeFileSync(path.join(repo, EDIT), `${BASE}mine\n`);
  const out = run(repo, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', 'switch_main SHA force');
  const found = /patch file: (\S+)/.exec(out.stderr);
  assert.ok(found, out.stderr);
  assert.ok(found[1].includes(`${path.sep}deploy-carry${path.sep}`), found[1]);
  assert.match(readFileSync(found[1], 'utf8'), /\+mine/);
});
