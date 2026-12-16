/* `once-upon backup` and `once-upon restore` as verbs: runVerb, a temp home, no spawn. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp } from './helpers.ts';

const seed = (home: string, dir?: string) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'token'), 'T\n');
  writeFileSync(path.join(home, 'backlog.jsonl'), '{"id":"a"}\n');
  writeFileSync(path.join(home, 'config.json'), JSON.stringify(dir ? { backup_dir: dir } : {}));
};

test('backup without a folder says how to set one; --if-due without one is quiet', async () => {
  const home = tmp('backup-verb-home');
  seed(home);
  const none = await runVerb(home, ['backup']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /backup_dir/);
  const quiet = await runVerb(home, ['backup', '--if-due']);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout, '');
});

test('backup writes a copy without the token, --if-due then skips, and restore --dry-run, a refusal and a forced restore work', async () => {
  const dir = tmp('backup-verb-out');
  const home = tmp('backup-verb-home2');
  seed(home, dir);
  const made = await runVerb(home, ['backup']);
  assert.equal(made.code, 0, made.stderr);
  assert.match(made.stdout, /^backed up 2 files/);
  const again = await runVerb(home, ['backup', '--if-due']);
  assert.equal(again.stdout, '');
  const copy = made.stdout.trim().split(' to ')[1] as string;
  assert.ok(!existsSync(path.join(copy, 'token')));
  const dry = await runVerb(home, ['restore', copy, '--dry-run']);
  assert.match(dry.stdout, /needs --force/);
  const refused = await runVerb(home, ['restore', copy]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--force/);
  const forced = await runVerb(home, ['restore', copy, '--force']);
  assert.equal(forced.code, 0, forced.stderr);
  assert.equal(readFileSync(path.join(home, 'token'), 'utf8'), 'T\n');
  assert.equal(readFileSync(path.join(home, 'backlog.jsonl'), 'utf8'), '{"id":"a"}\n');
});

test('restore into another home without a rewrite says the stories wait for doctor --fix', async () => {
  const dir = tmp('backup-verb-out3');
  const from = tmp('backup-verb-home3');
  seed(from, dir);
  const made = await runVerb(from, ['backup']);
  const copy = made.stdout.trim().split(' to ')[1] as string;
  const elsewhere = tmp('backup-verb-home4');
  const plain = await runVerb(elsewhere, ['restore', copy, '--force', '--no-rewrite-paths']);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /stories are not served until `once-upon doctor --fix`/);
  const same = await runVerb(from, ['restore', copy, '--force', '--no-rewrite-paths']);
  assert.doesNotMatch(same.stdout, /not served until/);
});
