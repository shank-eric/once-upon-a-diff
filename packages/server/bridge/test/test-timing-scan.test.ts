/*
 * Tests wait for what they need and keep to their temp home (card bl_mx3vcmap4d7a48: eight load or race fixes in 19 days, one
 * test at a time). A test file under packages/ that sleeps a fixed time (`new Promise(... setTimeout(resolve, N))`) passes on a
 * quiet Mac and fails under the load the deploy gate runs in: it waits with `waitFor` / `waitForLine` from the test-kit's `wait`
 * (or ticks `fakeClock`) instead. A test file that reads the real home (`os.homedir()`, `process.env.HOME`, a `/Users/` path)
 * reads this Mac's worktrees and settings: it uses `tmp()` and the env helper. Files that did so before the scan are listed in
 * configs/test-timing.allow.json, a ratchet: a file not listed fails, and a listed file that no longer needs its entry fails
 * too, so the list only shrinks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const SKIP_DIRS = new Set([
  'node_modules',
  '.output',
  '.wxt',
  'test-results',
  'vendor',
  'fixtures',
]);

/** A promise that settles on a timer: the fixed sleep. */
const SLEEP = /new Promise[^\n]*\bsetTimeout\(|=>\s*setTimeout\(\s*(?:resolve|res|done)\b/;
/** A call to a sleep helper (`pause(ms)`, `sleep(ms)`, `delay(ms)`): the same fixed sleep, one call away. */
const SLEEP_HELPER = /(?<![.\w])(?:pause|sleep|delay)\(/;
/** The real home: where this Mac's checkouts, worktrees and settings are. */
const REAL_HOME = /\bhomedir\(\)|process\.env\.HOME\b(?!\s*=)|['"`]\/Users\//;

/** What a test file's text does that the scan refuses: 'sleep' and 'home'. */
export function timingFlags(text: string): ('sleep' | 'home')[] {
  const flags: ('sleep' | 'home')[] = [];
  if (SLEEP.test(text) || SLEEP_HELPER.test(text)) {
    flags.push('sleep');
  }
  if (REAL_HOME.test(text)) {
    flags.push('home');
  }
  return flags;
}

function testFiles(dir: string): string[] {
  return readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      return SKIP_DIRS.has(entry.name) ? [] : testFiles(rel);
    }
    return /\.test\.(?:ts|mjs)$/.test(entry.name) ? [rel] : [];
  });
}

const ALLOWED: { sleep: string[]; home: string[] } = JSON.parse(
  readFileSync(path.join(REPO, 'configs/test-timing.allow.json'), 'utf8'),
);

test('no test file sleeps a fixed time or reads the real home, outside the allow-list', () => {
  const found: string[] = [];
  const used = { sleep: new Set<string>(), home: new Set<string>() };
  for (const file of testFiles('packages')) {
    if (file.endsWith('test-timing-scan.test.ts')) {
      continue;
    }
    for (const flag of timingFlags(readFileSync(path.join(REPO, file), 'utf8'))) {
      if (ALLOWED[flag].includes(file)) {
        used[flag].add(file);
      } else {
        found.push(`${file}: ${flag === 'sleep' ? 'fixed sleep' : 'reads the real home'}`);
      }
    }
  }
  assert.deepEqual(
    found,
    [],
    'wait with waitFor / waitForLine / fakeClock from @once-upon-a-diff/test-kit/wait, and use tmp() for a home',
  );
  for (const flag of ['sleep', 'home'] as const) {
    assert.deepEqual(
      ALLOWED[flag].filter((file) => !used[flag].has(file)),
      [],
      `configs/test-timing.allow.json ${flag}: entries a file no longer needs (remove them)`,
    );
  }
});

test('the scan sees a fixed sleep and a read of the real home, and not a wait helper or a temp home', () => {
  assert.deepEqual(timingFlags('await new Promise((r) => setTimeout(r, 50));'), ['sleep']);
  assert.deepEqual(
    timingFlags('const pause = (n) => new Promise((resolve) => setTimeout(resolve, n));'),
    ['sleep'],
  );
  assert.deepEqual(timingFlags('await pause(STATUS_FRESH_MS + 100);'), ['sleep']);
  assert.deepEqual(timingFlags('await sleep(10);'), ['sleep']);
  assert.deepEqual(timingFlags('await clock.pause();'), []);
  assert.deepEqual(timingFlags("path.join(os.homedir(), '.claude')"), ['home']);
  assert.deepEqual(timingFlags("const home = '/Users/eric/x';"), ['home']);
  assert.deepEqual(timingFlags("await waitForLine(() => log, 'ready');"), []);
  assert.deepEqual(timingFlags("process.env.HOME = tmp('h');"), []);
  assert.deepEqual(timingFlags('const timer = setTimeout(() => child.kill(), 8000);'), []);
});
