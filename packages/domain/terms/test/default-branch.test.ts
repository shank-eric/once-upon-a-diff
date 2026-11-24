import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultBranchCandidates,
  NON_WORK_BRANCHES,
  resolveDefaultBranch,
} from '../src/default-branch.ts';

test('resolveDefaultBranch finds main, then master, else null', () => {
  assert.equal(
    resolveDefaultBranch(null, (name) => name === 'main' || name === 'master'),
    'main',
  );
  assert.equal(
    resolveDefaultBranch(null, (name) => name === 'master'),
    'master',
  );
  assert.equal(
    resolveDefaultBranch(null, () => false),
    null,
  );
});

test("the repo's own answer comes first and is not repeated", () => {
  assert.deepEqual(defaultBranchCandidates('trunk'), ['trunk', 'main', 'master']);
  assert.deepEqual(defaultBranchCandidates('main'), ['main', 'master']);
  assert.equal(
    resolveDefaultBranch('trunk', (name) => name === 'trunk' || name === 'main'),
    'trunk',
  );
});

test('NON_WORK_BRANCHES holds the usual names and the other trunks', () => {
  for (const name of ['main', 'master', 'develop', 'development', 'trunk']) {
    assert.ok(NON_WORK_BRANCHES.has(name));
  }
});
