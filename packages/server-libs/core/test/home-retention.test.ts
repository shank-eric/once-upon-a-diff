/*
 * The home's per-consumer and per-session files go once their own end is a window old (home-retention.ts), and the landed story
 * folders at the root move under kept-stories/ (keep-stories.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { keptDirOf, indexStory, readIndex } from '@once-upon-a-diff/stories/placement';
import { sweepHome } from '../src/orchestration/bridge/home-retention.ts';
import { keepLandedStories } from '../src/orchestration/bridge/keep-stories.ts';

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-11-30T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function file(home: string, ...parts: string[]) {
  return path.join(home, ...parts);
}
function put(home: string, folder: string, name: string, body: object, days: number) {
  mkdirSync(file(home, folder), { recursive: true });
  writeJson(file(home, folder, name), body);
  const when = new Date(NOW - days * DAY);
  utimesSync(file(home, folder, name), when, when);
}
const beat = (days: number) => ({ consumer: 'x', pid: 1, state: 'waiting', at: ago(days) });

test('a listener file goes a week after its last beat, a fresh one stays', async () => {
  const home = tmp('home-ret-listeners');
  put(home, 'listeners', 'old.json', beat(8), 0);
  put(home, 'listeners', 'fresh.json', beat(6), 0);
  const report = await sweepHome(home, { now: NOW });
  assert.match(report.join(';'), /1 listener files removed/);
  assert.equal(existsSync(file(home, 'listeners', 'old.json')), false);
  assert.equal(existsSync(file(home, 'listeners', 'fresh.json')), true);
});

test('a cursor goes only once its listener file is gone and it is a week old; the dropped cursor reads as 0', async () => {
  const home = tmp('home-ret-cursors');
  put(home, 'listeners', 'kept.json', beat(1), 0);
  put(home, 'cursors', 'kept.json', { offset: 5, at: ago(30) }, 0); // its listener is there
  put(home, 'cursors', 'lone-old.json', { offset: 7, at: ago(8) }, 0);
  put(home, 'cursors', 'lone-new.json', { offset: 9, at: ago(2) }, 0);
  put(home, 'listeners', 'with-cursor.json', beat(9), 0);
  put(home, 'cursors', 'with-cursor.json', { offset: 3, at: ago(9) }, 0); // goes with its listener
  await sweepHome(home, { now: NOW });
  const has = (name: string) => existsSync(file(home, 'cursors', name));
  assert.deepEqual(
    [has('kept.json'), has('lone-old.json'), has('lone-new.json'), has('with-cursor.json')],
    [true, false, true, false],
  );
  assert.equal(new Inbox(home).getCursor('lone-old'), 0); // the replay risk, accepted
});

test('a deploy log goes a week after it was written', async () => {
  const home = tmp('home-ret-logs');
  for (const [name, days] of [
    ['deploy-a-old.log', 8],
    ['deploy-b-new.log', 6],
    ['bridge.log', 40],
  ] as const) {
    mkdirSync(file(home, 'logs'), { recursive: true });
    writeFileSync(file(home, 'logs', name), 'x');
    const when = new Date(NOW - days * DAY);
    utimesSync(file(home, 'logs', name), when, when);
  }
  await sweepHome(home, { now: NOW });
  assert.deepEqual(
    ['deploy-a-old.log', 'deploy-b-new.log', 'bridge.log'].map((name) =>
      existsSync(file(home, 'logs', name)),
    ),
    [false, true, true],
  );
});

test('a leftover status line temp file a day old goes, a session file of a live session or a fresh one stays; a dry run removes nothing', async () => {
  const home = tmp('home-ret-status');
  put(home, 'statusline', 'abc.json.123.tmp', {}, 3);
  put(home, 'statusline', 'def.json.456.tmp', {}, 0);
  put(home, 'listeners', 'old.json', beat(20), 0);
  await sweepHome(home, { now: NOW, dryRun: true });
  assert.ok(existsSync(file(home, 'statusline', 'abc.json.123.tmp')));
  assert.ok(existsSync(file(home, 'listeners', 'old.json')));
  await sweepHome(home, { now: NOW });
  assert.equal(existsSync(file(home, 'statusline', 'abc.json.123.tmp')), false);
  assert.ok(existsSync(file(home, 'statusline', 'def.json.456.tmp')));
});

function rootStory(home: string, id: string) {
  const dir = file(home, id);
  mkdirSync(dir, { recursive: true });
  writeJson(file(dir, 'meta.json'), { kind: 'local', title: id });
  writeJson(file(dir, 'chapters.json'), { title: id, chapters: [] });
  indexStory(home, id, dir);
}

test('doctor --fix moves landed root stories under kept-stories/, rewrites the index, and leaves open ones; readers find both places', () => {
  const home = tmp('home-ret-stories');
  rootStory(home, 'local-landed');
  rootStory(home, 'local-open');
  rootStory(home, 'local-taken');
  mkdirSync(keptDirOf(home, 'local-taken'), { recursive: true });
  const cards = new BacklogStore(home);
  for (const id of ['local-landed', 'local-taken']) {
    const card = cards.add({ title: id });
    cards.start(card.id, { branch: id });
    cards.link(card.id, { story: id });
    cards.done(card.id, { sha: 'abc1234', mergedAt: ago(1) });
  }
  indexStory(home, 'local-landed', file(home, 'local-landed'));
  assert.deepEqual(keepLandedStories(home, true), ['local-landed']); // dry run: only says
  assert.ok(existsSync(file(home, 'local-landed')));
  assert.deepEqual(keepLandedStories(home), ['local-landed']);
  assert.equal(existsSync(file(home, 'local-landed')), false);
  assert.ok(existsSync(keptDirOf(home, 'local-landed')));
  assert.equal(readIndex(home)['local-landed'], keptDirOf(home, 'local-landed'));
  assert.ok(existsSync(file(home, 'local-open')), 'an open story stays');
  assert.ok(existsSync(file(home, 'local-taken')), 'a taken place leaves the folder');
  const store = new StoryStore({ home });
  assert.equal(store.dirOf('local-landed'), keptDirOf(home, 'local-landed'));
  assert.equal(store.dirOf('local-open'), file(home, 'local-open'));
});

test('a root story whose merged.json (in state/) says merged moves; one closed with its branch deleted stays', () => {
  const home = tmp('home-ret-merged');
  rootStory(home, 'pr-merged');
  rootStory(home, 'pr-closed');
  const stories = new StoryStore({ home });
  stories.writeState('pr-merged', 'merged.json', { at: ago(1), why: 'merged', merged_at: ago(1) });
  stories.writeState('pr-closed', 'merged.json', { at: ago(1), why: 'closed, branch deleted' });
  assert.deepEqual(keepLandedStories(home), ['pr-merged']);
  assert.ok(existsSync(file(home, 'pr-closed')));
});
