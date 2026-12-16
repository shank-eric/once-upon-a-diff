import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { finishRun, startRun } from '../src/features/runs/service.ts';
import { recordFix } from '../src/features/runs/record-fix.ts';

const SID = 'abcdef01';
const SHA = 'b'.repeat(40);
const REPO = 'acme/widgets';
const BRANCH = 'feat/x';

const cardOnBranch = (store: BacklogStore, title: string) => {
  const item = store.add({ title, repo: REPO });
  store.start(item.id, { branch: BRANCH, repo: REPO });
  return item.id;
};
async function fixedRun(dir: string, name: string, card: string) {
  await startRun(dir, { name, sid: SID, task: 'fix', cwd: dir, card, role: 'fixer' });
  finishRun(dir, name, {
    sid: SID,
    state: 'done',
    outcome: 'fixed',
    result: { commit: SHA, branch: BRANCH, card },
  });
}
const fixInput = { repo: REPO, branch: BRANCH, sha: SHA, checkout: null, task: 'fix it', sid: SID };

test('recordFix: a run of another card on the branch does not cover the tip of the open card', async () => {
  const dir = tmp('record-fix-other');
  const store = new BacklogStore(dir);
  const own = cardOnBranch(store, 'own');
  const other = cardOnBranch(store, 'other');
  await fixedRun(dir, 'fix-other', other);
  const recorded = await recordFix(dir, fixInput);
  assert.equal(recorded.covered, false);
  assert.equal(recorded.card, own);
});

test('recordFix: the open card’s own run covers the tip, and nothing is recorded', async () => {
  const dir = tmp('record-fix-own');
  const own = cardOnBranch(new BacklogStore(dir), 'own');
  await fixedRun(dir, 'fix-own', own);
  const recorded = await recordFix(dir, fixInput);
  assert.equal(recorded.covered, true);
  assert.equal(recorded.card, own);
});
