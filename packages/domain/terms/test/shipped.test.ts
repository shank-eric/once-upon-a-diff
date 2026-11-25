import assert from 'node:assert/strict';
import test from 'node:test';
import { shippedAtMs, shippedPast, shippedWithin, treeShipState } from '../src/shipped.ts';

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
