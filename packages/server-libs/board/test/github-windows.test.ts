import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { UNCONFIRMED_MS } from '../src/stages/cards.ts';

test('GitHub cache windows keep their values, and UNCONFIRMED_MS is five watcher windows', () => {
  assert.deepEqual(GITHUB_WINDOWS, {
    watcherCache: 180000,
    watcherMaxBackoff: 1800000,
    refreshGap: 2000,
    listGap: 5000,
    mergeRules: 1800000,
    landMergedAsk: 600000,
    draftComments: 60000,
    loginRetry: 60000,
    freshness: 60000,
  });
  assert.equal(UNCONFIRMED_MS, 5 * GITHUB_WINDOWS.watcherCache);
  assert.equal(UNCONFIRMED_MS, 15 * 60 * 1000);
});
