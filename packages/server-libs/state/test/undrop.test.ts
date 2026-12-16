/*
 * `undrop` puts a dropped card back exactly as it was before its latest drop (a reopen wipes attach and start).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore, foldBacklog } from '../src/queues/backlog/index.ts';

const cardOf = (store: BacklogStore, id: string) => store.items().find((one) => one.id === id)!;

const stamp = (hour: number) => `2026-11-02T${String(hour).padStart(2, '0')}:00:00.000Z`;
type Row = Record<string, unknown>;
const add = (more: Row = {}): Row => ({
  op: 'add',
  id: 'bl_card000001',
  title: 'A card',
  note: null,
  repo: 'acme/widgets',
  branch: 'feat/x',
  worktree: '/tmp/wt',
  by: 'cli',
  at: stamp(8),
  ...more,
});
const row = (kind: string, hour: number, more: Row = {}): Row => ({
  op: kind,
  id: 'bl_card000001',
  by: 'cli',
  at: stamp(hour),
  ...more,
});
const fold = (rows: Row[]) => foldBacklog(rows.map((one) => JSON.stringify(one)).join('\n'))[0]!;
const STARTED = [
  add(),
  row('start', 9, { branch: 'feat/x', repo: 'acme/widgets' }),
  row('attach', 10, { repo: 'acme/widgets', branch: 'feat/x' }),
];

test('a drop then an undrop folds equal to before the drop: attach, start, hold and the story', () => {
  const before = [...STARTED, row('hold', 11, { on: true, reason: 'waiting' })];
  const back = fold([...before, row('drop', 12), row('undrop', 13)]);
  assert.deepEqual(back, fold(before));
  assert.equal(back.state, 'started');
  assert.equal(back.hold, true);
  assert.ok(back.attached);
  assert.equal(back.dropped_at, null);
});

test('an undrop restores someday and an old dropped_at (a card dropped twice goes back one drop at a time)', () => {
  const someday = [add(), row('someday', 9, { on: true })];
  assert.deepEqual(fold([...someday, row('drop', 10), row('undrop', 11)]), fold(someday));
  const twice = [add(), row('drop', 9, { closed_at: '2026-10-01T00:00:00.000Z' })];
  const second = fold([...twice, row('drop', 10)]);
  assert.equal(second.dropped_at, stamp(10));
  const first = fold([...twice, row('drop', 10), row('undrop', 11)]);
  assert.equal(first.state, 'dropped');
  assert.equal(first.dropped_at, '2026-10-01T00:00:00.000Z');
  assert.equal(
    fold([...twice, row('drop', 10), row('undrop', 11), row('undrop', 12)]).state,
    'open',
  );
});

test('an undrop of a card that was never dropped, or is landed, or came back by a reopen, changes nothing', () => {
  assert.deepEqual(fold([add(), row('undrop', 9)]), fold([add()]));
  const landed = [...STARTED, row('done', 11, { sha: 'a'.repeat(40) })];
  assert.deepEqual(fold([...landed, row('undrop', 12)]), fold(landed));
  const reopened = [add(), row('drop', 9), row('reopen', 10)];
  assert.deepEqual(fold([...reopened, row('undrop', 11)]), fold(reopened));
  assert.equal(foldBacklog(JSON.stringify(row('undrop', 9))).length, 0);
});

test('events a dropped card ignores stay ignored across a drop and an undrop', () => {
  const quiet = [...STARTED, row('drop', 11), row('hold', 12, { on: true }), row('undrop', 13)];
  assert.deepEqual(fold(quiet), fold(STARTED));
});

test('the store: drop then undrop round trips a started card, and writes nothing for a card that is not dropped', () => {
  const store = new BacklogStore(tmp('undrop-store'));
  const card = store.add({ title: 'work', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'feat-a', repo: 'acme/widgets' });
  store.hold(card.id, true, 'test', 'wait');
  const before = cardOf(store, card.id);
  store.drop(card.id, 'test');
  assert.equal(cardOf(store, card.id).state, 'dropped');
  assert.deepEqual(store.undrop(card.id, 'test'), before);
  const lines = readFileSync(store.file, 'utf8').split('\n').length;
  store.undrop(card.id, 'test');
  assert.equal(readFileSync(store.file, 'utf8').split('\n').length, lines);
});
