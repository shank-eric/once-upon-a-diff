import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { LOCK_RULES } from '../src/stores/fs/lock-rule.ts';
import { take } from '../src/heavy-lock/take.ts';

test('every lock waits longer than it takes to go stale, but usage, which must never block a tool', () => {
  for (const [name, rule] of Object.entries(LOCK_RULES)) {
    if (name === 'usage') {
      assert.ok(rule.waitMs < rule.staleMs, 'usage gives up early and runs unlocked');
    } else {
      assert.ok(rule.waitMs > rule.staleMs, `${name}: a waiter after a crash gets the lock`);
    }
  }
});

test('heavy lock: a folder with a holder file in it, even an old one, is waited on and kept', async () => {
  const lock = path.join(tmp('lock-rule'), 'heavy');
  mkdirSync(lock);
  const holder = path.join(lock, 'pid');
  writeFileSync(holder, '1234\n');
  const then = new Date(Date.now() - 3000); // older than leftoverMs (2 s), younger than stale
  utimesSync(lock, then, then);
  let got = false;
  const taking = take({
    lock,
    who: 'rule-test',
    pollMs: 50,
    staleMs: LOCK_RULES.heavy.staleMs,
    waiting: () => {},
    lost: () => {},
  }).then((taken) => {
    got = true;
    return taken;
  });
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(got, false, 'waited on, not cleared at the 2 s mark');
  assert.ok(existsSync(holder), 'the holder file is kept');
  rmSync(lock, { recursive: true }); // the holder lets go
  const { release } = await taking;
  await release();
});
