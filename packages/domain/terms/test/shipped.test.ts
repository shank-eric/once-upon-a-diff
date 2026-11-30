import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isShipped,
  shipOf,
  shippedAtMs,
  shippedPast,
  shippedWithin,
  treeShipState,
} from '../src/shipped.ts';

const HOUR = 3600 * 1000;

test('shippedAtMs reads the first time that parses: the merge time, else when it was noticed', () => {
  const merged = '2025-01-02T03:04:05.000Z';
  const noticed = '2025-01-02T04:00:00.000Z';
  assert.equal(shippedAtMs(merged, noticed), Date.parse(merged));
  assert.equal(shippedAtMs(null, noticed), Date.parse(noticed));
  assert.equal(shippedAtMs('', undefined, 'junk', noticed), Date.parse(noticed));
  assert.equal(shippedAtMs(5), 5);
  assert.ok(Number.isNaN(shippedAtMs(null, undefined, 'junk')));
  assert.ok(Number.isNaN(shippedAtMs()));
});

test('the window: exactly the window is within, past it is past, an unknown time is neither', () => {
  const now = Date.parse('2025-01-02T12:00:00Z');
  assert.equal(shippedWithin(now - HOUR, now, 1), true);
  assert.equal(shippedPast(now - HOUR, now, 1), false);
  assert.equal(shippedWithin(now - HOUR - 1, now, 1), false);
  assert.equal(shippedPast(now - HOUR - 1, now, 1), true);
  assert.equal(shippedWithin(now - 3 * HOUR, now, 4), true);
  assert.equal(shippedPast(NaN, now, 1), false);
  assert.equal(shippedWithin(NaN, now, 1), false);
});

test('treeShipState reads the scanner flags: either true shipped, both false open, the rest unknown', () => {
  const states = [true, false, null] as const;
  const got: Record<string, string> = {};
  for (const merged of states) {
    for (const superseded of states) {
      got[`${merged}/${superseded}`] = treeShipState({ merged, superseded });
    }
  }
  assert.deepEqual(got, {
    'true/true': 'shipped',
    'true/false': 'shipped',
    'true/null': 'shipped',
    'false/true': 'shipped',
    'null/true': 'shipped',
    'false/false': 'open',
    'false/null': 'unknown',
    'null/false': 'unknown',
    'null/null': 'unknown',
  });
});

test('shipOf: every source says shipped for the same fact; open and closed-without-merge are not shipped', () => {
  const stamp = '2025-01-02T03:04:05.000Z';
  const shippedMs = Date.parse(stamp);
  const rows: [string, Parameters<typeof shipOf>[0], 'shipped' | 'open' | 'unknown', number][] = [
    ['merged PR', { pr: { state: 'merged', merged_at: stamp } }, 'shipped', shippedMs],
    ['merged PR, no time', { pr: { state: 'merged' } }, 'shipped', NaN],
    ['merged PR, noticed', { pr: { state: 'merged' }, noticedMs: 7 }, 'shipped', 7],
    ['landed card', { landedAt: stamp }, 'shipped', shippedMs],
    [
      'landed earlier than the merge',
      { landedAt: stamp, pr: { state: 'merged', merged_at: '2026-01-01T00:00:00Z' } },
      'shipped',
      shippedMs,
    ],
    ['tree merged', { tree: { merged: true, superseded: false } }, 'shipped', NaN],
    ['tree superseded', { tree: { merged: false, superseded: true } }, 'shipped', NaN],
    [
      'story merged with merged_at',
      { story: { why: 'merged', at: '2030-01-01T00:00:00Z', merged_at: stamp } },
      'shipped',
      shippedMs,
    ],
    [
      'story merged, unparseable merged_at falls back to at',
      { story: { why: 'merged', at: stamp, merged_at: 'junk' } },
      'shipped',
      shippedMs,
    ],
    ['story merged, only at', { story: { why: 'merged', at: stamp } }, 'shipped', shippedMs],
    ['story merged, unparseable', { story: { why: 'merged', at: 'junk' } }, 'shipped', NaN],
    ['PR closed without merge', { pr: { state: 'closed' } }, 'unknown', NaN],
    ['PR open', { pr: { state: 'open' } }, 'open', NaN],
    ['tree open', { tree: { merged: false, superseded: false } }, 'open', NaN],
    ['tree unknown', { tree: { merged: null, superseded: null } }, 'unknown', NaN],
    ['nothing', {}, 'unknown', NaN],
  ];
  for (const [name, sources, state, atMs] of rows) {
    const got = shipOf(sources);
    assert.equal(got.state, state, name);
    assert.ok(Object.is(got.atMs, atMs), `${name}: ${got.atMs}`);
    assert.equal(isShipped(sources), state === 'shipped', name);
  }
});
