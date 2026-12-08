/*
 * On hold is a pause: the flag, its reason and its time fold from the `hold` row; a someday or a reopen sets `reset_at`, a hold
 * never does; a done, a drop and a reopen clear it; a card with a live run keeps showing in its column.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore, backlogCards, foldBacklog } from '../src/queues/backlog/backlog/index.ts';
import { standingOf } from '../src/queues/backlog/card-state.ts';

const NOW = Date.parse('2026-11-24T12:00:00Z');
const store = () => new BacklogStore(tmp('hold'));
const row = (file: string, fields: object) =>
  appendFileSync(
    file,
    `${JSON.stringify({ by: 'test', at: '2026-11-24T10:00:00.000Z', ...fields })}\n`,
  );

test('hold keeps the card’s work: it sets no reset_at, stores the reason and time, and a release clears both', () => {
  const backlog = store();
  const item = backlog.add({ title: 'Cutover', repo: 'acme/widgets' });
  const held = backlog.hold(item.id, true, 'eric', '  waiting on the vendor  ');
  assert.equal(held.hold, true);
  assert.equal(held.hold_reason, 'waiting on the vendor');
  assert.ok(held.hold_at);
  assert.equal(held.reset_at, undefined, 'a hold is not a mark that restarts the work');
  assert.equal(standingOf(held), 'onhold');
  const released = backlog.hold(item.id, false);
  assert.deepEqual([released.hold, released.hold_reason, released.hold_at], [false, null, null]);
  assert.equal(released.reset_at, undefined);
  // someday and a reopen still set it
  const set = backlog.someday(item.id, true);
  assert.ok(set.reset_at);
});

test('a done and a drop clear the hold, and a closed card takes none', () => {
  const backlog = store();
  const landed = backlog.add({ title: 'Landing' });
  backlog.hold(landed.id, true, null, 'later');
  const done = backlog.done(landed.id, {});
  assert.deepEqual([done.hold, done.hold_reason, done.hold_at], [false, null, null]);
  const dropped = backlog.add({ title: 'Dropping' });
  backlog.hold(dropped.id, true);
  assert.equal(backlog.drop(dropped.id).hold, false);
  for (const id of [landed.id, dropped.id]) {
    assert.throws(() => backlog.hold(id, true), /only a card still open or started can be on hold/);
  }
  // a hold row written after a landing (an old writer that read first) changes nothing
  row(backlog.file, { op: 'hold', id: landed.id, on: true });
  assert.equal(
    foldBacklog(readFileSync(backlog.file, 'utf8')).find((one) => one.id === landed.id)?.hold,
    false,
  );
});

test('old hold rows (no reason) fold as a pause, and a hold then a reopen after a drop is clear', () => {
  const backlog = store();
  const item = backlog.add({ title: 'Old' });
  row(backlog.file, { op: 'hold', id: item.id, on: true });
  const folded = backlog.items().find((one) => one.id === item.id);
  assert.deepEqual([folded?.hold, folded?.hold_reason], [true, null]);
  backlog.drop(item.id);
  const back = backlog.reopen(item.id);
  assert.deepEqual([back.hold, back.hold_at], [false, null]);
  assert.ok(back.reset_at, 'a reopen restarts the work');
});

test('an on hold started card shows an on_hold mark on its work card; a live run keeps it visible until it ends', () => {
  const backlog = store();
  const item = backlog.add({ title: 'Held work', repo: 'acme/widgets' });
  backlog.start(item.id, { branch: 'feat/h', repo: 'acme/widgets' });
  backlog.hold(item.id, true, null, 'paused');
  const work = () =>
    ({
      id: 'branch:h',
      kind: 'work',
      repo: 'acme/widgets',
      branch: 'feat/h',
      agents: [],
      title: 'h',
    }) as never as Parameters<typeof backlogCards>[1][0];
  const quiet = work();
  backlogCards(backlog.items(), [quiet], NOW);
  assert.equal(quiet.on_hold?.reason, 'paused');
  assert.equal(quiet.column, 'hold', 'a held card is in the On hold column with its reason');
  const busy = work();
  const live = { key: 'a:author', name: 'author', state: 'running' } as never;
  backlogCards(backlog.items(), [busy], NOW, {
    links: new Map(),
    views: new Map([[item.id, [live]]]),
  });
  assert.equal(busy.on_hold, undefined, 'a live run keeps the card in its column');
  assert.notEqual(busy.column, 'hold');
  const over = work();
  const done = { key: 'a:author', name: 'author', state: 'done' } as never;
  backlogCards(backlog.items(), [over], NOW, {
    links: new Map(),
    views: new Map([[item.id, [done]]]),
  });
  assert.equal(over.on_hold?.reason, 'paused', 'the run ended: it moves to On hold');
  // an open card is a card of its own, with the same mark
  const open = store();
  const plain = open.add({ title: 'Open one' });
  open.hold(plain.id, true);
  const [own] = backlogCards(open.items(), [], NOW);
  assert.deepEqual(own.on_hold, { reason: null, at: open.items()[0].hold_at });
  assert.equal(own.column, 'hold');
  open.hold(plain.id, false);
  assert.equal(
    backlogCards(open.items(), [], NOW)[0].column,
    'backlog',
    'unheld: back where it was',
  );
});

test('a run parked on your story review does not keep a held card out of On hold, and a release puts it back', () => {
  const backlog = store();
  const item = backlog.add({ title: 'Held, story parked', repo: 'acme/widgets' });
  backlog.start(item.id, { branch: 'feat/p', repo: 'acme/widgets' });
  backlog.hold(item.id, true, null, 'paused');
  const parked = { key: 'a:tell', name: 'tell', state: 'waiting', review: true } as never;
  const card = () =>
    ({
      id: 'branch:p',
      kind: 'work',
      repo: 'acme/widgets',
      branch: 'feat/p',
      agents: [],
      title: 'p',
      column: 'ready',
    }) as never as Parameters<typeof backlogCards>[1][0];
  const views = new Map([[item.id, [parked]]]);
  const held = card();
  backlogCards(backlog.items(), [held], NOW, { links: new Map(), views });
  assert.equal(held.column, 'hold');
  assert.equal(held.on_hold?.reason, 'paused');
  const asked = { key: 'a:author', name: 'author', state: 'waiting', review: false } as never;
  const question = card();
  backlogCards(backlog.items(), [question], NOW, {
    links: new Map(),
    views: new Map([[item.id, [asked]]]),
  });
  assert.equal(question.on_hold, undefined, 'a run waiting on a question still keeps its column');
  backlog.hold(item.id, false);
  const released = card();
  backlogCards(backlog.items(), [released], NOW, { links: new Map(), views });
  assert.equal(released.on_hold, undefined, 'released: no hold mark');
  assert.notEqual(released.column, 'hold');
});
