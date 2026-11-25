import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { isLaterRound } from '../src/queues/backlog/round.ts';

test('isLaterRound: the branch is ahead and the earlier round shipped (a PR, or a pushed work run)', () => {
  assert.equal(isLaterRound({ pr: 7 }, true), true);
  assert.equal(isLaterRound({ pr: null }, true, true), true);
  assert.equal(isLaterRound({ pr: { number: 7 } }, true), true);
});

test('isLaterRound: not ahead, or nothing shipped, is the first round', () => {
  assert.equal(isLaterRound({ pr: 7 }, false), false);
  assert.equal(isLaterRound({ pr: 7 }, undefined), false);
  assert.equal(isLaterRound({ pr: null }, true), false);
  assert.equal(isLaterRound({ pr: null }, true, false), false);
  assert.equal(isLaterRound({}, true), false);
});
