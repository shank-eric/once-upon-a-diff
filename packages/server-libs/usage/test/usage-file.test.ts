import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { LOCK_RULES } from '@once-upon-a-diff/adapters/stores/fs/lock-rule';
import {
  appendUsageLine,
  readUsageText,
  withUsageLock,
  writeUsageJson,
} from '../src/adapters/usage-file.ts';

const text = (file: string) => readFileSync(file, 'utf8');
const mode = (file: string) => statSync(file).mode & 0o777;

test('usage/: JSON files and the capped log are 0600 in a 0700 folder', () => {
  const home = tmp('fmt-usage');
  writeUsageJson(home, 'settings.json', { epoch: 1 });
  assert.equal(text(path.join(home, 'usage', 'settings.json')), '{\n  "epoch": 1\n}');
  assert.equal(mode(path.join(home, 'usage', 'settings.json')), 0o600);
  assert.equal(mode(path.join(home, 'usage')), 0o700);
  appendUsageLine(home, 'cli.log', 'a', 100);
  appendUsageLine(home, 'cli.log', 'b', 100);
  assert.equal(readUsageText(home, 'cli.log'), 'a\nb\n');
  assert.equal(mode(path.join(home, 'usage', 'cli.log')), 0o600);
  appendUsageLine(home, 'cli.log', 'c', 4);
  assert.equal(readUsageText(home, 'cli.log'), 'a\nb\n', 'at the cap: nothing more is written');
});

test('usage lock, the named exception: a stale lock is taken over, a fresh one is waited on for 1.5 s and then the work runs anyway', () => {
  const home = tmp('usage-lock');
  withUsageLock(home, 'x.json', () => {}); // makes the folder
  const lock = path.join(home, 'usage', 'x.json.lock');
  mkdirSync(lock);
  const started = Date.now();
  assert.equal(
    withUsageLock(home, 'x.json', () => 'ran'),
    'ran',
  );
  const waited = Date.now() - started;
  assert.ok(
    waited >= LOCK_RULES.usage.waitMs && waited < LOCK_RULES.usage.staleMs,
    'gave up before stale, ran unlocked',
  );
  assert.ok(existsSync(lock), 'the fresh holder keeps its lock');
  const then = new Date(Date.now() - LOCK_RULES.usage.staleMs - 1000);
  utimesSync(lock, then, then);
  const again = Date.now();
  assert.equal(
    withUsageLock(home, 'x.json', () => 'ran'),
    'ran',
  );
  assert.ok(Date.now() - again < 1000 && !existsSync(lock), 'stale: taken at once and released');
});
