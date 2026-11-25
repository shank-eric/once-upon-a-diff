import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOpenRunState,
  isSweptRunState,
  isWorkingRunState,
  RUN_OPEN,
  RUN_SWEPT,
  RUN_WORKING,
} from '../src/run-states.ts';

test('the three run state sets are pinned', () => {
  assert.deepEqual([...RUN_OPEN], ['running', 'waiting', 'plan', 'fixing']);
  assert.deepEqual([...RUN_WORKING], ['running', 'plan', 'fixing']);
  assert.deepEqual([...RUN_SWEPT], ['running', 'fixing']);
});

test('each predicate answers from its set, and an end state or no state is in none', () => {
  const states = [
    'running',
    'waiting',
    'plan',
    'fixing',
    'done',
    'failed',
    'stopped',
    'review',
    '',
    undefined,
    null,
  ];
  for (const state of states) {
    assert.equal(
      isOpenRunState(state),
      RUN_OPEN.some((open) => open === state),
      `open ${state}`,
    );
    assert.equal(
      isWorkingRunState(state),
      RUN_WORKING.some((work) => work === state),
      `working ${state}`,
    );
    assert.equal(
      isSweptRunState(state),
      RUN_SWEPT.some((swept) => swept === state),
      `swept ${state}`,
    );
  }
  for (const end of ['done', 'failed', 'stopped', 'review']) {
    assert.ok(!isOpenRunState(end) && !isWorkingRunState(end) && !isSweptRunState(end), end);
  }
  assert.ok(isOpenRunState('waiting') && !isWorkingRunState('waiting'));
});
