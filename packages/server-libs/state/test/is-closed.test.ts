import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { isClosed } from '../src/queues/backlog/cards/state.ts';

test('isClosed is true for a dropped or landed card, false for an open or started one', () => {
  assert.equal(isClosed({ state: 'open', landed_at: null }), false);
  assert.equal(isClosed({ state: 'started', landed_at: null }), false);
  assert.equal(isClosed({ state: 'dropped', landed_at: null }), true);
  assert.equal(isClosed({ state: 'open', landed_at: '2026-11-01T00:00:00Z' }), true);
  assert.equal(isClosed({ state: 'dropped', landed_at: '2026-11-01T00:00:00Z' }), true);
});
