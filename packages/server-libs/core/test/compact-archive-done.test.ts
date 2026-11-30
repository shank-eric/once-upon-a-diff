/*
 * `once-upon compact` archives a card someone added (compact-logs.ts, backlog-compact.ts) once it has been done or dropped for 14 days,
 * no open run names it, its branch is gone or merged and its story is approved or landed. `card status` still finds it, and
 * `backlog drop` and `reopen` (restoreArchivedCard) bring one back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { archivedCards, restoreArchivedCard } from '@once-upon-a-diff/state/queues/backlog/archive';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { cardsDiffer, compactLogs } from '../src/orchestration/bridge/compact-logs.ts';

const DAY = 24 * 3600 * 1000;
const NOW = new Date('2026-11-25T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

/** A checkout on main with a branch `unmerged` that main does not have, and `merged`, which it does. */
function checkout(): string {
  const repo = tmp('archive-done-repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'merged');
  git(repo, 'checkout', '-q', '-b', 'unmerged');
  writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'work');
  git(repo, 'checkout', '-q', 'main');
  return repo;
}

function build() {
  const home = tmp('archive-done');
  const repo = checkout();
  const store = new BacklogStore(home);
  const closed = (title: string, days: number, branch?: string) => {
    const card = store.add({ title, repo: 'acme/widgets' });
    if (branch) {
      store.start(card.id, { branch, repo: 'acme/widgets' });
    }
    store.done(card.id, { sha: 'abc1234', mergedAt: ago(days) });
    return card.id;
  };
  const plain15 = closed('plain 15', 15);
  const plain13 = closed('plain 13', 13);
  const run15 = closed('open run 15', 15);
  const unmerged15 = closed('unmerged 15', 15, 'unmerged');
  const merged15 = closed('merged 15', 15, 'merged');
  const dropped = store.add({ title: 'dropped 15' }).id;
  store.drop(dropped, 'test', ago(15));
  writeFileSync(
    path.join(home, 'agents.jsonl'),
    JSON.stringify({
      op: 'start',
      v: 1,
      id: 'abcd1234:busy',
      sid8: 'abcd1234',
      name: 'busy',
      run: 'r_0000000001',
      at: ago(1),
      kind: 'author',
      task: 't',
      card: run15,
    }) + '\n',
  );
  return { home, repo, store, plain15, plain13, run15, unmerged15, merged15, dropped };
}

const compact = (home: string, repo: string) =>
  compactLogs(home, { now: NOW, liveSessions: [], checkoutOf: () => repo });

test('only a plain card done 14 days ago or more goes to the archive, and reopen brings a dropped one back', () => {
  const world = build();
  const report = compact(world.home, world.repo);
  assert.match(report.join('\n'), /backlog\.jsonl/);
  const stored = new Set(world.store.items().map((one) => one.id));
  assert.deepEqual(
    [world.plain15, world.merged15, world.dropped].map((id) => stored.has(id)),
    [false, false, false],
  );
  assert.deepEqual(
    [world.plain13, world.run15, world.unmerged15].map((id) => stored.has(id)),
    [true, true, true],
  );
  const archived = archivedCards(world.home).map((one) => one.id);
  assert.deepEqual(new Set(archived), new Set([world.plain15, world.merged15, world.dropped]));

  // a done card comes back too: drop then reopen undoes it
  assert.ok(restoreArchivedCard(world.home, world.plain15));
  assert.equal(world.store.drop(world.plain15).state, 'dropped');
  assert.equal(world.store.reopen(world.plain15).state, 'open');
  assert.ok(restoreArchivedCard(world.home, world.dropped));
  assert.equal(world.store.reopen(world.dropped).state, 'open');
  assert.equal(restoreArchivedCard(world.home, world.dropped), null);
});

test('a second compact changes nothing, and a card with an unreadable story stays', () => {
  const world = build();
  compact(world.home, world.repo);
  assert.deepEqual(compact(world.home, world.repo), []);

  const storied = world.store.add({ title: 'told' });
  world.store.link(storied.id, { story: 'local-widgets-x' });
  world.store.done(storied.id, { sha: 'abc1234', mergedAt: ago(20) });
  compact(world.home, world.repo);
  assert.ok(world.store.items().some((one) => one.id === storied.id));
});

test('a card whose finished runs remain stays, so no run names a missing card; a cherry-picked branch counts as merged', () => {
  const world = build();
  const repo = world.repo;
  git(repo, 'checkout', '-q', '-b', 'picked', 'merged');
  writeFileSync(path.join(repo, 'c.txt'), 'c\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'pick me');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'cherry-pick', 'picked');
  const picked = world.store.add({ title: 'picked' });
  world.store.start(picked.id, { branch: 'picked', repo: 'acme/widgets' });
  world.store.done(picked.id, { sha: 'abc1234', mergedAt: ago(20) });
  const finished = world.store.add({ title: 'finished run' });
  world.store.done(finished.id, { sha: 'abc1234', mergedAt: ago(20) });
  const line = (event: object) =>
    JSON.stringify({ v: 1, sid8: 'abcd1234', at: ago(20), ...event }) + '\n';
  appendFileSync(
    path.join(world.home, 'agents.jsonl'),
    line({
      op: 'start',
      id: 'abcd1234:old',
      name: 'old',
      run: 'r_0000000002',
      kind: 'author',
      task: 't',
      card: finished.id,
    }) + line({ op: 'finish', id: 'abcd1234:old', run: 'r_0000000002', outcome: 'done' }),
  );
  compact(world.home, repo);
  const stored = new Set(world.store.items().map((one) => one.id));
  assert.equal(stored.has(picked.id), false);
  assert.equal(stored.has(finished.id), true);
});

test('a lapsed approval or a hand mark does not settle a story; a live approval or a check mark does', () => {
  const world = build();
  const stories = new StoryStore({ home: world.home });
  const approval = { at: ago(20), head_oid: 'a'.repeat(40), base_oid: null };
  const records: Record<string, object> = {
    'local-lapsed': { approval: { ...approval, lapsed: true } },
    'local-hand': { mark: { at: ago(20), by: 'manual' } },
    'local-live': { approval },
    'local-landed': { mark: { at: ago(20), by: 'delivered' } },
  };
  const cards: Record<string, string> = {};
  for (const [story, record] of Object.entries(records)) {
    stories.writeState(story, 'review.json', record);
    const card = world.store.add({ title: story });
    world.store.link(card.id, { story });
    world.store.done(card.id, { sha: 'abc1234', mergedAt: ago(20) });
    cards[story] = card.id;
  }
  compact(world.home, world.repo);
  const stored = new Set(world.store.items().map((one) => one.id));
  assert.deepEqual(
    Object.keys(records).map((story) => stored.has(cards[story]!)),
    [true, true, false, false],
  );
});

/** A stored card of a story, with a claim row, closed that many days ago (a `done` event is how the store closes one). */
function storyCard(days: number) {
  const home = tmp('story-card');
  const store = new BacklogStore(home);
  const id = store.add({ title: 'told', source: 'story', story: 'abc' }).id;
  const claim =
    JSON.stringify({ op: 'claim', id, agent: 'a-b', worktree: '/w', by: 't', at: ago(days + 1) }) +
    '\n';
  appendFileSync(store.file, claim);
  store.done(id, { sha: 'abc1234', mergedAt: ago(days) });
  return { home, store, id };
}

const claimRows = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.includes('"claim"'));

test('a story card closed 8 days ago is not archived, with its claim rows; at 31 days both move together', () => {
  const young = storyCard(8);
  compactLogs(young.home, { now: NOW, liveSessions: [], checkoutOf: () => null });
  assert.ok(young.store.items().some((one) => one.id === young.id));
  assert.equal(claimRows(young.store.file).length, 1);
  assert.equal(young.store.items().find((one) => one.id === young.id)?.worktree, '/w');

  const old = storyCard(31);
  compactLogs(old.home, { now: NOW, liveSessions: [], checkoutOf: () => null });
  assert.equal(
    old.store.items().some((one) => one.id === old.id),
    false,
  );
  assert.equal(claimRows(old.store.file).length, 0);
  const archived = readFileSync(path.join(old.home, 'archive', 'backlog-2026-10.jsonl'), 'utf8');
  assert.match(archived, /"claim"/);
});

test('the fold check refuses a plan that loses a closed card worktree', () => {
  const { store } = storyCard(8);
  const lines = readFileSync(store.file, 'utf8').split('\n').slice(0, -1);
  assert.equal(cardsDiffer(lines, lines), false);
  assert.equal(
    cardsDiffer(
      lines,
      lines.filter((line) => !line.includes('"claim"')),
    ),
    true,
  );
});
