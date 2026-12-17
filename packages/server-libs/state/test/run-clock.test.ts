/** The run clock table: runIsLive / runIsStale / runIsWorkingLive per kind, at the edges of each window. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUIET_MS,
  STALE_MS,
  STORYTELLER_STALE_MS,
  runIsLive,
  runIsOpenOffReview,
  runIsStale,
  runIsWorkingLive,
} from '../src/records/agents/events.ts';
import type { LedgerAgent } from '../src/records/agents/ledger.ts';

const NOW = Date.parse('2026-11-25T12:00:00Z');
const MIN = 60_000;
const run = (kind: string, state: string, silentMs: number | null) =>
  ({
    kind,
    state,
    started: silentMs === null ? null : new Date(NOW - silentMs),
    lastEvent: silentMs === null ? null : new Date(NOW - silentMs),
  }) as unknown as LedgerAgent;

test('the windows are 24 h, 1 h for a storyteller, 30 min for the sweep', () => {
  assert.equal(STALE_MS, 24 * 60 * MIN);
  assert.equal(STORYTELLER_STALE_MS, 60 * MIN);
  assert.equal(QUIET_MS, 30 * MIN);
});

const TABLE: [kind: string, silentMin: number, live: boolean][] = [
  ['storyteller', 59, true],
  ['storyteller', 61, false],
  ['storyteller', 25 * 60, false],
  ['author', 61, true],
  ['author', 23 * 60, true],
  ['author', 25 * 60, false],
  ['critic', 61, true],
  ['critic', 25 * 60, false],
  ['fixer', 61, true],
  ['helper', 25 * 60, false],
];

for (const [kind, silentMin, live] of TABLE) {
  test(`${kind} silent ${silentMin} min is ${live ? 'live' : 'stale'}`, () => {
    const one = run(kind, 'running', silentMin * MIN);
    assert.equal(runIsLive(one, NOW), live);
    assert.equal(runIsStale(one, NOW), !live);
    assert.equal(runIsWorkingLive(one, NOW), live);
  });
}

test('a run with no sign of life counts as now: live', () => {
  assert.equal(runIsLive(run('storyteller', 'running', null), NOW), true);
});

test('a parked run is open and live but not working-live; an ended run is neither', () => {
  const parked = run('author', 'waiting', 61 * MIN);
  assert.equal(runIsLive(parked, NOW), true);
  assert.equal(runIsWorkingLive(parked, NOW), false);
  assert.equal(runIsLive(run('author', 'done', 0), NOW), false);
});

test('a storyteller parked at a question or story review keeps the 24 h clock; a working one gets the hour', () => {
  for (const state of ['waiting', 'plan']) {
    const parked = run('storyteller', state, 2 * 60 * MIN);
    assert.equal(runIsLive(parked, NOW), true, state);
    assert.equal(runIsStale(parked, NOW), false, state);
    assert.equal(runIsLive(run('storyteller', state, 25 * 60 * MIN), NOW), false, state);
  }
  for (const state of ['running', 'fixing']) {
    assert.equal(runIsLive(run('storyteller', state, 2 * 60 * MIN), NOW), false, state);
  }
});

test('runIsOpenOffReview: open runs count, a story review parked run and an ended run do not', () => {
  const open = (state: string, review?: boolean) => ({ state, review }) as unknown as LedgerAgent;
  for (const state of ['running', 'plan', 'fixing', 'waiting']) {
    assert.equal(runIsOpenOffReview(open(state)), true, state);
  }
  assert.equal(runIsOpenOffReview(open('waiting', true)), false);
  assert.equal(runIsOpenOffReview(open('done')), false);
});
