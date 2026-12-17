import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  type Stats,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import lockfile from 'proper-lockfile';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { updateJson, waitSeam, withLock } from '../src/stores/fs/lock.ts';
import { syncBuiltinESMExports } from 'node:module';
import nodeFs from 'node:fs';
import { identityOf, removeJudged, type FolderIdentity } from '../src/stores/fs/folder-claim.ts';
import { fsJudging, removeLeftover } from '../src/stores/fs/folder-lock.ts';

const LOCK_MODULE = JSON.stringify(path.resolve(import.meta.dirname, '../src/stores/fs/lock.ts'));

test('processes that update one file at once under its lock keep every change, and let the lock go', async () => {
  const file = path.join(tmp('lock'), 'count.json');
  const script = path.join(tmp('lock-script'), 'counter.ts');
  writeFileSync(
    script,
    `import { updateJson } from ${LOCK_MODULE};
for (let n = 0; n < 25; n++) updateJson(process.argv[2], { count: 0 }, (value) => { value.count += 1; });
`,
  );
  const children = [1, 2, 3, 4].map(
    () =>
      new Promise((resolve) =>
        spawn(process.execPath, [script, file], { stdio: 'inherit' }).on('close', resolve),
      ),
  );
  assert.deepEqual(await Promise.all(children), [0, 0, 0, 0]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).count, 100);
  assert.ok(!existsSync(`${file}.lock`));
});

const ageOf = (target: string, seconds: number) => {
  const old = new Date(Date.now() - seconds * 1000);
  utimesSync(target, old, old);
};

/** Runs withLock on `file` in another process, which writes `<file>.ran` once it holds the lock. */
function contender(file: string) {
  const script = path.join(tmp('lock-script'), 'contender.ts');
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';
import { withLock } from ${LOCK_MODULE};
withLock(process.argv[2], () => writeFileSync(process.argv[2] + '.ran', ''));
`,
  );
  return spawn(process.execPath, [script, file], { stdio: 'inherit' });
}

const settle = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

test('a lock folder nobody has touched for over the stale age is taken over at once: a live holder cannot be told from a dead one', () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  mkdirSync(lock);
  ageOf(lock, 60);
  const started = Date.now();
  assert.equal(
    withLock(file, () => 'ran'),
    'ran',
  );
  assert.ok(Date.now() - started < 1000, 'no wait');
  assert.ok(!existsSync(lock));
});

test('a lock younger than the stale age is waited for, even one that a holder has not touched for a while', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  mkdirSync(lock);
  ageOf(lock, 20);
  const waiter = contender(file);
  try {
    await settle(1500);
    assert.ok(!existsSync(`${file}.ran`), 'the waiter is still waiting');
    assert.equal(waiter.exitCode, null);
    rmdirSync(lock); // the holder lets go
    await new Promise((resolve) => waiter.on('close', resolve));
    assert.ok(existsSync(`${file}.ran`), 'and runs once the holder let go');
  } finally {
    waiter.kill('SIGKILL');
  }
});

test('a wait past the limit throws, naming the lock, and leaves the lock alone', () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  mkdirSync(lock);
  const before = waitSeam.limitMs;
  waitSeam.limitMs = 300;
  try {
    const started = Date.now();
    assert.throws(
      () => withLock(file, () => 'ran'),
      (err: Error) => err.message.includes(lock) && err.message.includes('remove the folder'),
    );
    assert.ok(Date.now() - started >= 300, 'it waited out the limit first');
    assert.ok(existsSync(lock), 'the holder keeps its lock');
  } finally {
    waitSeam.limitMs = before;
  }
});

test('a holder whose lock was taken from it finishes normally: its release failing does not turn finished work into an error', () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const result = withLock(file, () => {
    // the package no longer counts the lock as ours (what a takeover leaves in this process): its release throws
    lockfile.unlockSync(file, { realpath: false });
    return 'ran';
  });
  assert.equal(result, 'ran', 'its finished work is not turned into an error');
  assert.ok(!existsSync(`${file}.lock`));
});

test(
  'a lock that cannot be made fails at once instead of waiting out the limit',
  {
    skip: process.getuid?.() === 0 ? 'root can write anywhere' : false,
  },
  () => {
    const dir = tmp('lock');
    chmodSync(dir, 0o500);
    try {
      const started = Date.now();
      assert.throws(
        () => withLock(path.join(dir, 'builds.json'), () => 'ran'),
        (err: NodeJS.ErrnoException) => err.code === 'EACCES',
      );
      assert.ok(Date.now() - started < 1000, 'no wait');
    } finally {
      chmodSync(dir, 0o700);
    }
  },
);

// `<file>.lock` was a file (made by an earlier version, holding a pid).

test('a lock FILE left by an earlier version is cleared once it is old, whatever its age beyond that', () => {
  for (const seconds of [5, 600]) {
    const file = path.join(tmp('lock'), 'builds.json');
    const lock = `${file}.lock`;
    writeFileSync(lock, JSON.stringify({ pid: 99999999, at: new Date().toISOString() }));
    ageOf(lock, seconds);
    const started = Date.now();
    assert.equal(
      withLock(file, () => 'ran'),
      'ran',
    );
    assert.ok(Date.now() - started < 1000, `a ${seconds} s old file: no wait`);
    assert.ok(!existsSync(lock), 'no lock path is left');
  }
});

test('a lock FILE an earlier version made a moment ago is waited for, not removed, and the run goes once it is gone', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const waiter = contender(file);
  try {
    await settle(800);
    assert.ok(existsSync(lock), 'the young file is left alone');
    assert.ok(!existsSync(`${file}.ran`), 'and waited for');
    rmSync(lock); // the old holder lets go
    await new Promise((resolve) => waiter.on('close', resolve));
    assert.ok(existsSync(`${file}.ran`));
    assert.ok(!existsSync(lock));
  } finally {
    waiter.kill('SIGKILL');
  }
});

test('a lock FILE that stays young is cleared once it passes two seconds', () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  writeFileSync(lock, 'x');
  const started = Date.now();
  assert.equal(
    withLock(file, () => 'ran'),
    'ran',
  );
  const waited = Date.now() - started;
  assert.ok(waited >= 1500 && waited < 5000, `waited ${waited} ms`);
  assert.ok(!existsSync(lock));
});

test('a throw lets the lock go and writes nothing; a nested lock on the same file runs at once', () => {
  const file = path.join(tmp('lock'), 'fixes.json');
  writeFileSync(file, '{"a":1}');
  assert.throws(() =>
    updateJson<Record<string, number>, void>(file, {}, (value) => {
      value.a = 2;
      throw new Error('no');
    }),
  );
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}');
  assert.ok(!existsSync(`${file}.lock`));
  const inner = withLock(file, () =>
    updateJson<Record<string, number>, number>(file, {}, (value) => {
      value.b = 3;
      return value.b;
    }),
  );
  assert.equal(inner, 3);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).b, 3);
  assert.ok(!existsSync(`${file}.lock`), 'let go when the outer hold ends');
});

test('removing a leftover goes by kind: a file or link is unlinked, a filled folder emptied and removed, an empty folder (a fresh lock) never', () => {
  const dir = tmp('lock');
  const file = path.join(dir, 'a.lock');
  writeFileSync(file, 'x');
  assert.equal(removeLeftover(file), true);
  assert.ok(!existsSync(file));

  const link = path.join(dir, 'b.lock');
  symlinkSync(path.join(dir, 'nowhere'), link);
  assert.equal(removeLeftover(link), true);

  const filled = path.join(dir, 'c.lock');
  mkdirSync(filled);
  writeFileSync(path.join(filled, 'pid'), '1');
  writeFileSync(path.join(filled, 'who'), 'x');
  assert.equal(removeLeftover(filled), true);
  assert.ok(!existsSync(filled));

  const fresh = path.join(dir, 'd.lock'); // another process's lock, made after the leftover was judged
  mkdirSync(fresh);
  assert.equal(removeLeftover(fresh), false);
  assert.ok(existsSync(fresh), 'an empty lock folder is left alone');
  assert.equal(removeLeftover(path.join(dir, 'gone.lock')), false);
});

test('removing a leftover folder takes turns: while another waiter holds the claim on it, it is left and false is returned', () => {
  const filled = path.join(tmp('lock'), 'e.lock');
  mkdirSync(filled);
  writeFileSync(path.join(filled, 'pid'), '1');
  const seen = identityOf(filled) as FolderIdentity;
  mkdirSync(`${filled}.take-${seen.ino}-${seen.birthtimeMs}`);
  assert.equal(removeLeftover(filled), false);
  assert.ok(existsSync(filled), 'not removed while the claim is held');
});

/** A pid that is not alive: a child that has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.on('close', resolve));
  return child.pid as number;
}

/** A lock folder whose `.who` names `pid`, as a holder that was killed would leave it. */
function heldBy(file: string, pid: number): string {
  const lock = `${file}.lock`;
  mkdirSync(lock);
  writeFileSync(`${lock}.who`, `${pid}\n`);
  return lock;
}

test('a lock whose .who names a dead pid is taken after about 2 s, not before', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = heldBy(file, await deadPid());
  const waiter = contender(file);
  try {
    await settle(1000);
    assert.ok(!existsSync(`${file}.ran`), 'not taken before 2 s');
    await new Promise((resolve) => waiter.on('close', resolve));
    assert.ok(existsSync(`${file}.ran`), 'taken once the lock is 2 s old');
    assert.ok(!existsSync(lock) && !existsSync(`${lock}.who`), 'and let go, .who included');
  } finally {
    waiter.kill('SIGKILL');
  }
});

test('a lock whose .who names a live process is not taken at 2 s', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  heldBy(file, process.pid);
  const waiter = contender(file);
  try {
    await settle(3000);
    assert.ok(!existsSync(`${file}.ran`), 'a live holder keeps its lock');
    assert.equal(waiter.exitCode, null);
  } finally {
    waiter.kill('SIGKILL');
  }
});

test("two waiters for a dead holder's lock: one at a time gets it", async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  heldBy(file, await deadPid());
  const script = path.join(tmp('lock-script'), 'exclusive.ts');
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs';
import { withLock } from ${LOCK_MODULE};
withLock(process.argv[2], () => {
  appendFileSync(process.argv[2] + '.log', 'in\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  appendFileSync(process.argv[2] + '.log', 'out\\n');
});
`,
  );
  const children = [1, 2, 3, 4].map(
    () =>
      new Promise((resolve) =>
        spawn(process.execPath, [script, file], { stdio: 'inherit' }).on('close', resolve),
      ),
  );
  assert.deepEqual(await Promise.all(children), [0, 0, 0, 0]);
  const log = readFileSync(`${file}.log`, 'utf8').trim().split('\n');
  assert.deepEqual(log, ['in', 'out', 'in', 'out', 'in', 'out', 'in', 'out']);
});

test("a waiter that judged a dead holder's lock does not take a newer live holder's lock, even after a long stall", async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = heldBy(file, await deadPid());
  const was = identityOf(lock) as FolderIdentity; // waiter A judges the dead holder's folder, then stalls
  const judged = { ino: was.ino, birthtimeMs: was.birthtimeMs - 1000 };
  rmdirSync(lock); // waiter B takes the lock: a new folder, its live pid, held for over 2 s (sync work, so no mtime refresh)
  unlinkSync(`${lock}.who`);
  heldBy(file, process.pid);
  ageOf(lock, 3);
  assert.throws(
    () =>
      lockfile.lockSync(file, {
        realpath: false,
        stale: 2000,
        fs: fsJudging(lock, judged),
        onCompromised: () => {},
      }),
    (err: NodeJS.ErrnoException) => err.code === 'ELOCKED',
  );
  assert.ok(existsSync(lock), "B's lock is still there");
  // the same folder, past the short age, is still taken
  const release = lockfile.lockSync(file, {
    realpath: false,
    stale: 2000,
    fs: fsJudging(lock, identityOf(lock)),
    onCompromised: () => {},
  });
  release();
});

test('a waiter that judged a folder does not take another folder that got the same inode number', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = heldBy(file, process.pid);
  ageOf(lock, 3);
  const now = identityOf(lock) as FolderIdentity;
  const reused = { ino: now.ino, birthtimeMs: now.birthtimeMs - 1000 };
  assert.throws(
    () =>
      lockfile.lockSync(file, {
        realpath: false,
        stale: 2000,
        fs: fsJudging(lock, reused),
        onCompromised: () => {},
      }),
    (err: NodeJS.ErrnoException) => err.code === 'ELOCKED',
  );
  assert.ok(existsSync(lock), "the live holder's lock is still there");
});

test("a waiter stalled between its stat and its rmdir does not take the live holder's lock from the waiter that took the dead holder's", async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = heldBy(file, await deadPid());
  ageOf(lock, 3);
  const judged = identityOf(lock);
  const options = { realpath: false, stale: 2000, onCompromised: () => {} };
  const waiterA = fsJudging(lock, judged);
  const waiterB = fsJudging(lock, judged);
  let released: (() => void) | undefined;
  let stalled = false;
  const stallingB = {
    ...waiterB,
    statSync: (target: string) => {
      const stat = (waiterB.statSync as (target: string) => Stats)(target);
      if (!stalled) {
        stalled = true; // B has judged the dead folder; A takes it over before B's rmdir
        released = lockfile.lockSync(file, { ...options, fs: waiterA });
      }
      return stat;
    },
  };
  assert.throws(
    () => lockfile.lockSync(file, { ...options, fs: stallingB }),
    (err: NodeJS.ErrnoException) => err.code === 'ELOCKED',
    'B must not take the lock while A holds it',
  );
  assert.ok(existsSync(lock), "A's folder is still there");
  released?.();
  assert.ok(!existsSync(lock), 'and A can let go of it');
});

test('the judged-lock shim holds for a relative lock path too', async () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = heldBy(file, await deadPid());
  const was = identityOf(lock) as FolderIdentity;
  const judged = { ino: was.ino, birthtimeMs: was.birthtimeMs - 1000 };
  rmdirSync(lock);
  unlinkSync(`${lock}.who`);
  heldBy(file, process.pid);
  ageOf(lock, 3);
  const relative = path.relative(process.cwd(), file);
  assert.notEqual(relative, file);
  assert.throws(
    () =>
      lockfile.lockSync(relative, {
        realpath: false,
        stale: 2000,
        fs: fsJudging(path.relative(process.cwd(), lock), judged),
        onCompromised: () => {},
      }),
    (err: NodeJS.ErrnoException) => err.code === 'ELOCKED',
  );
  assert.ok(existsSync(lock), "B's lock is still there");
});

function judgedClaim(lock: string): { seen: { ino: number; birthtimeMs: number }; claim: string } {
  const stat = statSync(lock);
  const seen = { ino: stat.ino, birthtimeMs: stat.birthtimeMs };
  return { seen, claim: `${lock}.take-${seen.ino}-${seen.birthtimeMs}` };
}

const codeOf = (code: string) => (err: NodeJS.ErrnoException) => err.code === code;

test('removeJudged removes the judged folder and leaves no claim behind', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  removeJudged(lock, seen);
  assert.ok(!existsSync(lock));
  assert.ok(!existsSync(claim));
});

test('removeJudged on a folder that is gone throws ENOENT and makes nothing', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  rmdirSync(lock);
  assert.throws(() => removeJudged(lock, seen), codeOf('ENOENT'));
  assert.ok(!existsSync(lock));
  assert.ok(!existsSync(claim));
});

test('removeJudged refuses while another waiter holds the claim, and leaves the folder', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  mkdirSync(claim);
  assert.throws(() => removeJudged(lock, seen), codeOf('ELOCKED'));
  assert.ok(existsSync(lock));
  assert.ok(existsSync(claim), "the other waiter's claim is not ours to remove");
});

test('a claim left by a killed process is cleared once it is old, and the takeover then goes', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  mkdirSync(claim);
  ageOf(claim, 60);
  assert.throws(() => removeJudged(lock, seen), codeOf('ELOCKED'));
  assert.ok(!existsSync(claim));
  removeJudged(lock, seen);
  assert.ok(!existsSync(lock));
});

test('removeJudged refuses a folder another process made since, and a stall after the claim cannot change that', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  rmdirSync(lock);
  mkdirSync(lock);
  assert.throws(() => removeJudged(lock, seen), codeOf('ELOCKED'));
  assert.ok(existsSync(lock));
  assert.ok(!existsSync(claim));
});

test('a lock judged by age alone (no dead holder named) is still guarded: its rmdir refuses a folder made since', () => {
  const file = path.join(tmp('lock'), 'builds.json');
  const lock = `${file}.lock`;
  mkdirSync(lock);
  const shim = fsJudging(lock, null);
  (shim.statSync as (target: string) => unknown)(lock);
  rmdirSync(lock);
  mkdirSync(lock);
  assert.throws(() => (shim.rmdirSync as (target: string) => void)(lock), codeOf('ELOCKED'));
  assert.ok(existsSync(lock));
});

function failClaims(code: string, afterClaim?: () => void): void {
  const real = nodeFs.mkdirSync;
  mock.method(nodeFs, 'mkdirSync', (target: string, ...rest: unknown[]) => {
    if (!String(target).includes('.take-')) {
      return (real as (...args: unknown[]) => unknown)(target, ...rest);
    }
    if (!afterClaim) {
      throw Object.assign(new Error(code), { code });
    }
    (real as (...args: unknown[]) => unknown)(target, ...rest);
    afterClaim();
    return undefined;
  });
  syncBuiltinESMExports();
}

function restoreFs(): void {
  mock.restoreAll();
  syncBuiltinESMExports();
}

test('a holder lets go of its own lock when no claim folder can be made, and a takeover then still throws', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen } = judgedClaim(lock);
  failClaims('ENOSPC');
  try {
    assert.throws(() => removeJudged(lock, seen), codeOf('ENOSPC'));
    assert.ok(existsSync(lock));
    removeJudged(lock, seen, true);
    assert.ok(!existsSync(lock));
  } finally {
    restoreFs();
  }
});

test('a folder swapped in after the claim is made is refused: the second check, not the first, guards the rmdir', () => {
  const lock = path.join(tmp('lock'), 'a.lock');
  mkdirSync(lock);
  const { seen, claim } = judgedClaim(lock);
  failClaims('', () => {
    rmdirSync(lock);
    mkdirSync(lock);
  });
  try {
    assert.throws(() => removeJudged(lock, seen), codeOf('ELOCKED'));
  } finally {
    restoreFs();
  }
  assert.ok(existsSync(lock), 'the swapped-in folder is not removed');
  assert.ok(!existsSync(claim));
});
