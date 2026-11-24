import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import {
  closedAtMs,
  displayStateOf,
  isClosed,
  isDropped,
  isLanded,
  isParked,
  standingOf,
  yieldsToDraftPr,
  type CardStanding,
} from '../src/queues/backlog/card-state.ts';

const LANDED = '2026-11-01T00:00:00Z';
const card = (over: Record<string, unknown> = {}) => ({
  state: 'open' as 'open' | 'started' | 'dropped',
  landed_at: null as string | null,
  hold: false,
  parked_at: null as string | null,
  ...over,
});

const TABLE: [string, ReturnType<typeof card>, CardStanding, boolean][] = [
  ['open', card(), 'open', false],
  ['open and held', card({ hold: true }), 'held', false],
  ['open and reopened', card({ parked_at: LANDED }), 'held', false],
  ['started', card({ state: 'started' }), 'started', false],
  ['started and held', card({ state: 'started', hold: true }), 'started', false],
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

test('isParked is hold or a parked mark', () => {
  assert.equal(isParked(card()), false);
  assert.equal(isParked(card({ hold: true })), true);
  assert.equal(isParked(card({ parked_at: LANDED })), true);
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

test('yieldsToDraftPr only for an open parked card with a PR whose card is a draft', () => {
  const held = { ...card({ hold: true }), pr: 7 };
  assert.equal(yieldsToDraftPr(held, { pr: { draft: true } }), true);
  assert.equal(yieldsToDraftPr(held, { pr: { draft: false } }), false);
  assert.equal(yieldsToDraftPr({ ...held, hold: false }, { pr: { draft: true } }), false);
  assert.equal(yieldsToDraftPr({ ...held, pr: null }, { pr: { draft: true } }), false);
  assert.equal(yieldsToDraftPr({ ...held, state: 'started' }, { pr: { draft: true } }), false);
});
