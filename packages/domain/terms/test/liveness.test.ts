import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BINDING_FRESH_MS,
  LISTENER_HANDLING_MS,
  LISTENER_WAITING_MS,
  LISTENING_STRETCH_MS,
  QUESTION_BACKLOG_MS,
  QUESTION_RELAY_STALL_MS,
  QUESTION_STALL_MS,
  SESSION_QUIET_MS,
} from '../src/liveness.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// The docs (docs/state-map.md, README) quote these numbers: a change here means those lines change too.
test('each liveness window keeps the value the docs quote', () => {
  assert.equal(LISTENER_WAITING_MS, 15 * SECOND);
  assert.equal(LISTENER_HANDLING_MS, 10 * MINUTE);
  assert.equal(SESSION_QUIET_MS, 30 * MINUTE);
  assert.equal(QUESTION_STALL_MS, 5 * MINUTE);
  assert.equal(QUESTION_RELAY_STALL_MS, 15 * MINUTE);
  assert.equal(BINDING_FRESH_MS, 24 * HOUR);
  assert.equal(QUESTION_BACKLOG_MS, 24 * HOUR);
});

test('a listening stretch is a whole handover plus one waiting beat', () => {
  assert.equal(LISTENING_STRETCH_MS, 10 * MINUTE + 15 * SECOND);
});
