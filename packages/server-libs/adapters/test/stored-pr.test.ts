import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { parseStoredPr, readStoredPr } from '../src/github/stored-pr.ts';

test('a stored PR reads into our words, keeping every host value', () => {
  const pr = parseStoredPr({
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    author: { login: 'ann' },
    baseRefName: 'main',
    headRefName: 'f',
    baseRefOid: 'b',
    headRefOid: 'h',
    state: 'MERGED',
    isDraft: true,
    reviewDecision: '',
    mergeStateStatus: 'SOMETHING_NEW',
    reviewRequests: [{ slug: 'team' }],
    commits: [{ oid: 'c', committedDate: 'd', messageHeadline: 's', messageBody: 'm' }],
    reviews: [{ author: null, state: 'DISMISSED', submittedAt: 't', body: 'x' }],
  });
  assert.ok(pr);
  assert.equal(pr.repo, 'acme/widgets');
  assert.equal(pr.author, 'ann');
  assert.equal(pr.baseOid, 'b');
  assert.equal(pr.headOid, 'h');
  assert.equal(pr.state, 'merged');
  assert.equal(pr.decision, '');
  assert.equal(pr.mergeState, 'something_new');
  assert.deepEqual(pr.requested, ['team']);
  assert.deepEqual(pr.commits, [{ oid: 'c', at: 'd', subject: 's', body: 'm' }]);
  assert.deepEqual(pr.reviews, [{ author: undefined, verdict: 'dismissed', at: 't', body: 'x' }]);
});

test('missing fields stay absent, and a missing or non-object file is null', () => {
  const pr = parseStoredPr({ number: 1, author: null });
  assert.equal(pr?.repo, '');
  assert.equal(pr?.author, undefined);
  assert.deepEqual(pr?.commits, []);
  assert.equal(parseStoredPr('x'), null);
  const dir = tmp('stored-pr');
  assert.equal(readStoredPr(dir), null);
  writeJson(path.join(dir, 'pr.json'), { number: 3 });
  assert.equal(readStoredPr(dir)?.number, 3);
});
