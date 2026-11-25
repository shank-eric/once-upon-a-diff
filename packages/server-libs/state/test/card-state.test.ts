import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import {
  closedAtMs,
  displayStateOf,
  isClosed,
  isDropped,
  isLanded,
  isOnHold,
  isSomeday,
  standingOf,
  resetAtMs,
  yieldsToDraftPr,
  type CardStanding,
} from '../src/queues/backlog/card-state.ts';

const LANDED = '2026-11-01T00:00:00Z';
const card = (over: Record<string, unknown> = {}) => ({
  state: 'open' as 'open' | 'started' | 'dropped',
  landed_at: null as string | null,
  hold: false,
  someday: false,
  reset_at: null as string | null,
  ...over,
});

const TABLE: [string, ReturnType<typeof card>, CardStanding, boolean][] = [
  ['open', card(), 'open', false],
  ['open and on hold', card({ hold: true }), 'onhold', false],
  ['open and reopened (no standing of its own)', card({ reset_at: LANDED }), 'open', false],
  ['open and someday', card({ someday: true }), 'someday', false],
  ['started', card({ state: 'started' }), 'started', false],
  ['started and on hold', card({ state: 'started', hold: true }), 'onhold', false],
  ['open and landed', card({ landed_at: LANDED }), 'landed', true],
  ['started and landed', card({ state: 'started', landed_at: LANDED }), 'landed', true],
  ['landed and held', card({ landed_at: LANDED, hold: true }), 'landed', true],
  ['dropped', card({ state: 'dropped' }), 'dropped', true],
  ['dropped with a landing', card({ state: 'dropped', landed_at: LANDED }), 'dropped', true],
];

for (const [name, item, standing, closed] of TABLE) {
  test(`standingOf and isClosed: ${name}`, () => {
    assert.equal(standingOf(item), standing);
    assert.equal(isClosed(item), closed);
    assert.equal(isDropped(item), standing === 'dropped');
    assert.equal(isLanded(item), !!item.landed_at);
  });
}

test('isOnHold is the hold mark alone: someday and a reopen are not it', () => {
  assert.equal(isOnHold(card()), false);
  assert.equal(isOnHold(card({ hold: true })), true);
  assert.equal(isOnHold(card({ someday: true, reset_at: LANDED })), false);
  assert.equal(isSomeday(card({ someday: true })), true);
});

test('resetAtMs reads the someday or reopen time, never a hold', () => {
  assert.equal(resetAtMs(card({ reset_at: LANDED })), Date.parse(LANDED));
  assert.ok(Number.isNaN(resetAtMs(card({ hold: true }))));
});

test('displayStateOf says done for a landed card, dropped stays dropped', () => {
  assert.equal(displayStateOf(card({ landed_at: LANDED })), 'done');
  assert.equal(displayStateOf(card({ state: 'dropped', landed_at: LANDED })), 'dropped');
  assert.equal(displayStateOf(card({ state: 'started' })), 'started');
});

test('closedAtMs reads the drop time, else the landing time', () => {
  assert.equal(closedAtMs({ dropped_at: LANDED, landed_at: null }), Date.parse(LANDED));
  assert.equal(closedAtMs({ dropped_at: null, landed_at: LANDED }), Date.parse(LANDED));
  assert.ok(Number.isNaN(closedAtMs({ dropped_at: null, landed_at: null })));
});

test('yieldsToDraftPr only for an open reopened or someday card with a PR whose card is a draft: a hold keeps its work, so it rides', () => {
  const held = { ...card({ reset_at: LANDED }), pr: 7 };
  assert.equal(yieldsToDraftPr(held, { pr: { draft: true } }), true);
  assert.equal(yieldsToDraftPr(held, { pr: { draft: false } }), false);
  assert.equal(yieldsToDraftPr({ ...held, reset_at: null }, { pr: { draft: true } }), false);
  assert.equal(
    yieldsToDraftPr({ ...held, ...card({ hold: true }), pr: 7 }, { pr: { draft: true } }),
    false,
  );
  assert.equal(yieldsToDraftPr({ ...held, pr: null }, { pr: { draft: true } }), false);
  assert.equal(yieldsToDraftPr({ ...held, state: 'started' }, { pr: { draft: true } }), false);
});
