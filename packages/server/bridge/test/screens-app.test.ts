/**
 * scripts/screens-app.mjs, this repo's screens recipe: it starts, answers its fixture story's page and its seeded board, stops on
 * SIGTERM and leaves no process and no temp folder; `--urls` prints the pages' URLs and starts nothing. A real process is the
 * point (the recipe's `start` is a command the shoot spawns and kills).
 */
import '@once-upon-a-diff/test-kit/tmp-root';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor, waitForLine } from '@once-upon-a-diff/test-kit/wait';
import { ROOT } from './script-helpers.ts';
import { boardKey, viewKey } from '@once-upon-a-diff/state/records/page-links/page-key';
import type { BoardData } from '@once-upon-a-diff/contracts/types';

const SCRIPT = path.join(ROOT, 'scripts/screens-app.mjs');

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('screens-app.mjs answers /local/<fixture id>/, then stops and leaves nothing behind', async () => {
  const child = spawn(process.execPath, [SCRIPT, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  try {
    const line = await waitForLine(() => stdout, /^screens-app: http:\/\//m, { timeoutMs: 20000 });
    const url = line.replace('screens-app: ', '').trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/local\/screens-fixture\/#key=page\./);
    assert.notEqual(new URL(url).port, '4823');
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="ou-local-boot"/);
    // the page loads its story with the key in the shot URL's fragment: the story's own route answers it with the title
    const key = new URL(url).hash.replace('#key=', '');
    const story = await fetch(new URL('/api/stories/screens-fixture', url), {
      headers: { Authorization: `Bearer ${key}` },
    });
    assert.equal(story.status, 200);
    assert.match(await story.text(), /A fixture story/);
    const keyless = await fetch(new URL('/api/stories/screens-fixture', url));
    assert.notEqual(keyless.status, 200);
  } finally {
    child.kill('SIGTERM');
  }
  assert.equal(await exited, 0);
  await waitFor(() => !alive(child.pid as number), { label: 'the process to be gone' });
});

// where each seeded card lands (scripts/screens-board-seed.mjs): a change to the board's events or columns breaks this test,
// and not a story's shots
const SEEDED_COLUMNS: Record<string, string> = {
  'Open: add a search box to the widget list': 'backlog',
  'Working: retire the old widget importer': 'working',
  'Checks: cache the widget thumbnails': 'checks',
  'On hold: rename the widget settings page': 'hold',
  'Someday: a dark theme for widgets': 'backlog',
  'Landed: fix the widget count': 'done',
};

test('screens-app.mjs serves the seeded board and nothing of the real home, sessions or checkouts', async () => {
  const child = spawn(process.execPath, [SCRIPT, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
  try {
    const line = await waitForLine(() => stdout, /^screens-app: http:\/\//m, { timeoutMs: 20000 });
    const origin = new URL(line.replace('screens-app: ', '').trim()).origin;
    const page = await fetch(`${origin}/board/`);
    assert.equal(page.status, 200);
    const keyless = await fetch(`${origin}/api/board`);
    assert.notEqual(keyless.status, 200);
    const answer = await fetch(`${origin}/api/board`, {
      headers: { Authorization: `Bearer ${urlsKey(await urlsOf(['--port', '0']), 'board')}` },
    });
    assert.equal(answer.status, 200, 'the board key of the fixture token opens the board');
    const board = (await answer.json()) as BoardData;
    const seen: Record<string, string> = {};
    for (const lane of board.lanes) {
      for (const card of lane.cards) {
        seen[card.title] = card.column;
      }
    }
    assert.deepEqual(seen, SEEDED_COLUMNS);
    assert.equal(board.warning, null, 'no "no status hook" setup banner across the shot');
    assert.equal(board.worktrees, null, 'worktrees stay off: no real checkout is read');
    assert.deepEqual(board.editors, []);
    assert.deepEqual(board.listeners, []);
  } finally {
    child.kill('SIGTERM');
  }
  assert.equal(await exited, 0);
});

/** `--urls` output: each line is `<page> <url>`. */
async function urlsOf(args: string[]): Promise<string[]> {
  const child = spawn(process.execPath, [SCRIPT, '--urls', ...args], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  assert.equal(await new Promise((resolve) => child.once('exit', resolve)), 0);
  return out.trim().split('\n');
}

const urlsKey = (lines: string[], page: string): string =>
  new URL(lines.find((row) => row.startsWith(`${page} `))!.split(' ')[1]).hash.replace('#key=', '');

test('screens-app.mjs --urls prints the story and board URLs with their keys, and starts nothing', async () => {
  const lines = await urlsOf([]);
  assert.equal(lines.length, 2);
  const [story, board] = lines.map((row) => new URL(row.split(' ')[1]));
  assert.ok(lines[0].startsWith('story ') && lines[1].startsWith('board '));
  assert.equal(story.origin, 'http://127.0.0.1:4917');
  assert.equal(story.pathname, '/local/screens-fixture/');
  assert.equal(board.pathname, '/board/');
  assert.equal(urlsKey(lines, 'story'), viewKey('screens-app-fixture-token', 'screens-fixture'));
  assert.equal(urlsKey(lines, 'board'), boardKey('screens-app-fixture-token'));
  const custom = await urlsOf(['--port', '5011']);
  assert.match(custom[0], /^story http:\/\/127\.0\.0\.1:5011\//);
  const live = spawn(process.execPath, [SCRIPT, '--urls', '--port', '4823'], { stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => live.once('exit', resolve)), 2);
});

test('screens-app.mjs refuses the live bridge port', async () => {
  const child = spawn(process.execPath, [SCRIPT, '--port', '4823'], { stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => child.once('exit', resolve)), 2);
});

test('screens-app.mjs stops when its parent dies hard, so no bridge is left serving', async () => {
  const parent = spawn(
    process.execPath,
    [
      '-e',
      `const c = require('node:child_process').spawn(process.execPath, [${JSON.stringify(SCRIPT)}, '--port', '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
       c.stdout.once('data', () => process.stdout.write('pid ' + c.pid + '\\n')); setInterval(() => {}, 1000);`,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let out = '';
  parent.stdout.on('data', (chunk) => (out += chunk));
  const line = await waitForLine(() => out, /^pid \d+$/m, { timeoutMs: 20000 });
  const pid = Number(line.replace('pid ', ''));
  try {
    parent.kill('SIGKILL');
    await waitFor(() => !alive(pid), { label: 'the orphaned bridge to stop', timeoutMs: 20000 });
  } finally {
    if (alive(pid)) {
      process.kill(pid, 'SIGKILL');
    }
  }
});

test('screens-app.mjs leaves no temp folder when its start fails', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'screens-app-test-'));
  const env = { ...process.env, TMPDIR: tmp };
  const first = spawn(process.execPath, [SCRIPT, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
  let stdout = '';
  first.stdout.on('data', (chunk) => (stdout += chunk));
  const firstExit = new Promise((resolve) => first.once('exit', resolve));
  try {
    const line = await waitForLine(() => stdout, /^screens-app: http:\/\//m, { timeoutMs: 20000 });
    const port = new URL(line.replace('screens-app: ', '').trim()).port;
    const second = spawn(process.execPath, [SCRIPT, '--port', port], { stdio: 'ignore', env });
    assert.equal(await new Promise((resolve) => second.once('exit', resolve)), 1);
    assert.equal(readdirSync(tmp).length, 1, 'only the running first instance has a temp folder');
  } finally {
    first.kill('SIGTERM');
    await firstExit;
    assert.deepEqual(readdirSync(tmp), []);
    rmSync(tmp, { recursive: true, force: true });
  }
});
