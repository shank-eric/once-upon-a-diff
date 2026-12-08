/*
 * The home's backup and restore (features/backup), the stale-backup doctor line and the bridge's daily backup job. All in
 * temp folders; no bridge is started.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  utimesSync,
} from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import { jsonLines, readLogText } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { backupSources, unclassified } from '../src/features/backup/plan.ts';
import { isDue, listBackups, runBackup } from '../src/features/backup/backup.ts';
import { planRestore, runRestore } from '../src/features/backup/restore.ts';
import { rewriteText } from '../src/features/backup/rewrite-paths.ts';
import { backupFinding } from '../src/orchestration/bridge/doctor/backup-checks.ts';
import { FIRST_BACKUP_MS, startDailyBackup } from '../src/orchestration/bridge/daily-backup.ts';

const put = (home: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
  writeFileSync(path.join(home, file), text);
};

function fixtureHome(name: string): string {
  const home = tmp(name);
  put(home, 'token', 'SECRET-TOKEN\n');
  put(home, 'backlog.jsonl', '{"id":"a","worktree":"/srv/old/wt/a"}\n{"id":"b"}\n{"id":"torn');
  put(home, 'agents.jsonl', '{"cwd":"/srv/old/code/x","note":"see /srv/old/code/x"}\n');
  put(home, 'stories.json', JSON.stringify({ s1: '/srv/old/code/x/.once-upon/s1' }));
  put(home, 'checkouts.json', JSON.stringify({ x: '/srv/old/code/x', '/srv/old/k': 'k' }));
  put(
    home,
    'config.json',
    JSON.stringify({ port: 4823, house_rules: `${path.resolve(home)}/house-rules.md` }),
  );
  put(home, 'prefs.json', '{}');
  put(home, 'archive/backlog-2026-11.jsonl', '{"id":"old"}\n');
  put(home, 'state/x.json', '{}');
  put(home, 'kept-stories/done/meta.json', '{}');
  put(home, 'local-repo-branch/meta.json', '{}');
  put(home, 'logs/big.jsonl', 'x');
  put(home, 'bridge.log', 'x');
  put(home, 'bridge.json', '{}');
  put(home, 'agents.jsonl.20261208.bak', 'x');
  put(home, 'usage/u.json', 'x');
  return home;
}

test('the allow-list: listed files and story folders in, the token and the bridge own files out, a new file is flagged', () => {
  const home = fixtureHome('backup-plan-home');
  const sources = backupSources(home);
  assert.deepEqual(sources, [
    'agents.jsonl',
    'archive/backlog-2026-11.jsonl',
    'backlog.jsonl',
    'checkouts.json',
    'config.json',
    'kept-stories/done/meta.json',
    'local-repo-branch/meta.json',
    'prefs.json',
    'state/x.json',
    'stories.json',
  ]);
  assert.deepEqual(unclassified(home), []);
  put(home, 'brand-new.json', '{}');
  assert.deepEqual(unclassified(home), ['brand-new.json']);
  assert.ok(!backupSources(home).includes('brand-new.json'));
});

test('a backup copies the allow-list, leaves the token out, keeps the torn last line, and keeps the 2 newest copies', () => {
  const home = fixtureHome('backup-home');
  const dir = tmp('backup-out');
  const first = runBackup(home, dir, { now: new Date(2026, 11, 1, 10, 0, 0) });
  assert.equal(first.files, 10);
  assert.ok(!existsSync(path.join(first.copy, 'token')));
  assert.ok(!existsSync(path.join(first.copy, 'logs')));
  const torn = readFileSync(path.join(first.copy, 'backlog.jsonl'), 'utf8');
  assert.equal(torn, readFileSync(path.join(home, 'backlog.jsonl'), 'utf8'));
  assert.equal(jsonLines(readLogText(path.join(first.copy, 'backlog.jsonl'))).length, 2);
  runBackup(home, dir, { now: new Date(2026, 11, 2, 10, 0, 0) });
  const third = runBackup(home, dir, { now: new Date(2026, 11, 3, 10, 0, 0) });
  assert.equal(third.pruned.length, 1);
  assert.deepEqual(
    listBackups(dir).map((copy) => copy.name),
    ['once-upon-backup-20261202-100000', 'once-upon-backup-20261203-100000'],
  );
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith('.partial')),
    [],
  );
});

test('a backup leaves foreign folders alone, refuses a folder inside the home, and is due only when the newest copy is old', () => {
  const home = fixtureHome('backup-foreign-home');
  const dir = tmp('backup-foreign-out');
  mkdirSync(path.join(dir, 'photos'));
  runBackup(home, dir, { now: new Date(2026, 11, 1), keep: 1 });
  runBackup(home, dir, { now: new Date(2026, 11, 2), keep: 1 });
  assert.ok(existsSync(path.join(dir, 'photos')));
  assert.equal(listBackups(dir).length, 1);
  assert.throws(() => runBackup(home, path.join(home, 'inside')), /inside the home/);
  assert.equal(isDue(dir, new Date(2026, 11, 2, 5)), false);
  assert.equal(isDue(dir, new Date(2026, 11, 3, 1)), true);
  assert.equal(isDue(tmp('backup-empty-out'), new Date()), true);
});

test('a backup copies archive/ after the top-level files, so a compaction mid-backup cannot lose a card', () => {
  const home = fixtureHome('backup-order-home');
  const { copy } = runBackup(home, tmp('backup-order-out'), { now: new Date(2026, 11, 1) });
  const order = (
    JSON.parse(readFileSync(path.join(copy, 'manifest.json'), 'utf8')) as {
      files: { path: string }[];
    }
  ).files.map((file) => file.path);
  assert.ok(order.indexOf('archive/backlog-2026-11.jsonl') > order.indexOf('state/x.json'));
  assert.equal(order.at(-1), 'archive/backlog-2026-11.jsonl');
});

test('a backup removes the stale .partial folders it named, and leaves fresh ones and foreign ones', () => {
  const home = fixtureHome('backup-partial-home');
  const dir = tmp('backup-partial-out');
  const names = [
    'once-upon-backup-20261101-100000.partial',
    'once-upon-backup-20261102-100000.partial',
  ];
  const foreign = 'my-notes.partial';
  for (const name of [...names, foreign]) {
    put(dir, `${name}/x`, 'x');
  }
  const old = new Date(2026, 11, 1);
  utimesSync(path.join(dir, names[0]!), old, old);
  utimesSync(path.join(dir, foreign), old, old);
  const now = new Date(2026, 11, 2, 10, 0, 0);
  utimesSync(path.join(dir, names[1]!), now, now);
  runBackup(home, dir, { now });
  assert.ok(!existsSync(path.join(dir, names[0]!)));
  assert.ok(existsSync(path.join(dir, names[1]!)));
  assert.ok(existsSync(path.join(dir, foreign)));
});

test('restore refuses a copy without a manifest, a damaged file, a non-empty home without --force; --force moves the old home aside and keeps its token', () => {
  const home = fixtureHome('restore-src');
  const dir = tmp('restore-out');
  const { copy } = runBackup(home, dir, { now: new Date(2026, 11, 1) });
  assert.throws(() => runRestore(dir, tmp('restore-x')), /no valid manifest/);
  const target = path.join(tmp('restore-parent'), 'home');
  assert.throws(() => runRestore(`${copy}.partial`, target), /unfinished|no valid manifest/);
  // a non-empty home
  assert.throws(() => runRestore(copy, home), /not empty/);
  const moved = runRestore(copy, home, { force: true, now: new Date(2026, 11, 5) });
  assert.ok(moved.movedAside && existsSync(path.join(moved.movedAside, 'logs/big.jsonl')));
  assert.equal(readFileSync(path.join(home, 'token'), 'utf8'), 'SECRET-TOKEN\n');
  assert.ok(!existsSync(path.join(home, 'logs')));
  // round trip into a fresh home: included files equal, no token
  const fresh = path.join(tmp('restore-fresh-parent'), 'home');
  runRestore(copy, fresh);
  assert.ok(!existsSync(path.join(fresh, 'token')));
  for (const file of backupSources(home)) {
    assert.equal(
      readFileSync(path.join(fresh, file), 'utf8'),
      readFileSync(path.join(copy, file), 'utf8'),
    );
  }
  // damage
  writeFileSync(path.join(copy, 'prefs.json'), '{"x":1}');
  assert.throws(
    () => runRestore(copy, path.join(tmp('restore-bad'), 'home')),
    /does not match the manifest/,
  );
});

test('restore refuses a running bridge', () => {
  const home = fixtureHome('restore-live-src');
  const { copy } = runBackup(home, tmp('restore-live-out'), { now: new Date(2026, 11, 1) });
  const target = tmp('restore-live-home');
  put(target, 'bridge.json', JSON.stringify({ pid: process.pid, port: 4823, token: 'x' }));
  assert.throws(() => runRestore(copy, target, { force: true }), /bridge .* is running/);
});

test('restore rewrites the old machine paths in values only, not keys or notes, only when asked', () => {
  const src = fixtureHome('restore-rewrite-src');
  const { copy } = runBackup(src, tmp('restore-rewrite-out'), { now: new Date(2026, 11, 1) });
  const extra = [{ from: '/srv/old', to: '/srv/new' }];
  const plan = planRestore(copy, path.join(tmp('rw-parent'), 'home'), extra);
  assert.equal(plan.counts['stories.json'], 1);
  assert.equal(plan.counts['agents.jsonl'], 1);
  assert.equal(plan.counts['backlog.jsonl'], 1);
  const plain = path.join(tmp('rw-plain'), 'home');
  runRestore(copy, plain, { map: extra });
  assert.match(readFileSync(path.join(plain, 'stories.json'), 'utf8'), /\/srv\/old\//);
  const home = path.join(tmp('rw-yes'), 'home');
  runRestore(copy, home, { rewrite: true, map: extra });
  const stories = JSON.parse(readFileSync(path.join(home, 'stories.json'), 'utf8'));
  assert.equal(stories.s1, '/srv/new/code/x/.once-upon/s1');
  const checkouts = JSON.parse(readFileSync(path.join(home, 'checkouts.json'), 'utf8'));
  assert.deepEqual(Object.keys(checkouts).sort(), ['/srv/old/k', 'x']);
  assert.equal(checkouts.x, '/srv/new/code/x');
  const agents = readFileSync(path.join(home, 'agents.jsonl'), 'utf8');
  assert.match(agents, /"cwd":"\/srv\/new\/code\/x"/);
  assert.match(agents, /"note":"see \/srv\/old\/code\/x"/);
  const backlog = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8');
  assert.ok(backlog.endsWith('{"id":"torn'), 'a torn last line is kept byte for byte');
  assert.match(backlog, /\/srv\/new\/wt\/a/);
  // the config's own home path follows the new home
  assert.match(
    readFileSync(path.join(home, 'config.json'), 'utf8'),
    new RegExp(`${home}/house-rules.md`),
  );
});

test('rewriteText keeps a file with nothing to change as it was', () => {
  const text = '{"a":"/elsewhere"}';
  assert.deepEqual(rewriteText(text, false, [{ from: '/srv/old', to: '/n' }]), {
    text,
    count: 0,
  });
});

test('the doctor line: not configured is INFO, missing folder and old or no copy WARN, a fresh copy PASS', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  assert.equal(backupFinding(null, false, null, now).level, 'INFO');
  assert.equal(backupFinding('/b', false, null, now).level, 'WARN');
  assert.equal(backupFinding('/b', true, null, now).level, 'WARN');
  const old = backupFinding('/b', true, '2026-12-04T11:00:00Z', now);
  assert.equal(old.level, 'WARN');
  assert.match(old.detail, /4 days old/);
  assert.equal(old.fix, 'Run: once-upon backup');
  assert.equal(backupFinding('/b', true, '2026-12-06T12:00:00Z', now).level, 'PASS');
});

test('the daily job spawns `backup --if-due` once after the first delay, then every day, logs only a made backup or a failure, and stops', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const logs: string[] = [];
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      if (calls === 1) {
        return { code: 0, stdout: 'backed up 3 files to /b/x\n', stderr: '', timedOut: false };
      }
      return calls === 2
        ? { code: 1, stdout: '', stderr: 'boom', timedOut: false }
        : { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    const stop = startDailyBackup('/h', (line) => logs.push(line), { spawn });
    mock.timers.tick(FIRST_BACKUP_MS);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    mock.timers.tick(DAY_MS);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(DAY_MS);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 3);
    assert.deepEqual(logs, ['backed up 3 files to /b/x', 'daily backup failed (exit 1): boom']);
    stop();
    mock.timers.tick(DAY_MS);
    assert.equal(calls, 3);
  } finally {
    mock.timers.reset();
  }
});
