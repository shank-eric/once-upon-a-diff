// Spawns node because tmp-root sweeps and removes at import and at process exit: only a child with its own TMPDIR can show both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';

const MODULE = import.meta.resolve('@once-upon-a-diff/test-kit/tmp-root');
const HOUR = 60 * 60 * 1000;

function loadIn(osTmp: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: osTmp };
  delete env.ONCE_UPON_TEST_OS_TMPDIR;
  const script = `import ${JSON.stringify(MODULE)}; console.log(process.env.TMPDIR);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env,
    encoding: 'utf8',
  });
  return { status: child.status, stderr: child.stderr, parent: child.stdout.trim() };
}

function setup() {
  const osTmp = tmp('tmp-root-');
  const base = path.join(osTmp, 'once-upon-tests');
  mkdirSync(base);
  const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;
  const made = (pid: number, ageMs: number) => {
    const dir = path.join(base, `${pid}-${Date.now() - ageMs}`);
    mkdirSync(dir);
    return dir;
  };
  return { osTmp, base, deadPid, made };
}

test('the parent is gone after a normal exit and the base stays', () => {
  const { osTmp, base } = setup();
  const run = loadIn(osTmp);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.parent.startsWith(base + path.sep));
  assert.ok(!existsSync(run.parent));
  assert.ok(existsSync(base));
});

test('a load removes a dead parent over an hour old and keeps a live pid, a young parent and other names', () => {
  const { base, osTmp, deadPid, made } = setup();
  const old = made(deadPid, 2 * HOUR);
  const live = made(process.pid, 2 * HOUR);
  const young = made(deadPid, 60_000);
  const other = path.join(base, 'not-a-parent');
  mkdirSync(other);
  const run = loadIn(osTmp);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!existsSync(old));
  assert.ok(existsSync(live));
  assert.ok(existsSync(young));
  assert.ok(existsSync(other));
});

test('a symlink named like a dead parent loses only the link', () => {
  const { base, osTmp, deadPid } = setup();
  const target = tmp('tmp-root-target-');
  writeFileSync(path.join(target, 'keep.txt'), 'x');
  const link = path.join(base, `${deadPid}-${Date.now() - 2 * HOUR}`);
  symlinkSync(target, link);
  const run = loadIn(osTmp);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!existsSync(link));
  assert.ok(existsSync(path.join(target, 'keep.txt')));
});

test('a dead parent that cannot be removed does not fail the import', () => {
  const { base, osTmp, deadPid, made } = setup();
  const stuck = made(deadPid, 2 * HOUR);
  const locked = path.join(stuck, 'locked');
  mkdirSync(locked);
  writeFileSync(path.join(locked, 'file'), 'x');
  chmodSync(locked, 0o555);
  try {
    const run = loadIn(osTmp);
    assert.equal(run.status, 0, run.stderr);
    assert.ok(existsSync(stuck));
    assert.ok(!existsSync(run.parent));
    assert.ok(existsSync(base));
  } finally {
    chmodSync(locked, 0o755);
  }
});
