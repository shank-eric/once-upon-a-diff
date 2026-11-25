import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as runs from '../src/run-windows.ts';

test('the run windows keep the values the docs quote', () => {
  const HOUR = 3600 * 1000;
  assert.equal(runs.STALE_MS, 24 * HOUR);
  assert.equal(runs.QUIET_MS, 30 * 60 * 1000);
  assert.equal(runs.STORYTELLER_STALE_MS, HOUR);
  assert.equal(runs.HELPER_IDLE_MS, 8 * HOUR);
});

test('isSilentPast is true only past the window', () => {
  assert.equal(runs.isSilentPast(0, 1000, 1000), false);
  assert.equal(runs.isSilentPast(0, 1001, 1000), true);
});
