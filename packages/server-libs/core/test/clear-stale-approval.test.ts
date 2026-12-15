import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { clearStaleApproval } from '../src/features/review/approve.ts';

const APPROVED = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** APPROVED story approved at APPROVED (carried from `from` when given). */
function approvedAt(from?: string) {
  const home = tmp('stale-approval');
  writeJson(path.join(home, 's1', 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(home, 's1', 'meta.json'), { head_oid: APPROVED });
  writeJson(path.join(home, 'state', 's1', 'review.json'), {
    approval: {
      at: new Date().toISOString(),
      head_oid: APPROVED,
      base_oid: null,
      ...(from && { carried: { from, at: new Date().toISOString(), run: '' } }),
    },
  });
  return new StoryStore({ home });
}

test('an Update that tells commits the approval does not name clears it', () => {
  const stories = approvedAt();
  clearStaleApproval(stories, 's1', OTHER);
  assert.equal(readApproval(stories, 's1'), null);
});

test('an Update over the approved commit, or over the commit a carried approval was first given for, keeps it', () => {
  const stories = approvedAt();
  clearStaleApproval(stories, 's1', APPROVED);
  assert.equal(readApproval(stories, 's1')?.head_oid, APPROVED);
  const carried = approvedAt(OTHER);
  clearStaleApproval(carried, 's1', OTHER);
  assert.equal(readApproval(carried, 's1')?.head_oid, APPROVED);
  clearStaleApproval(carried, 's1', undefined);
  assert.equal(readApproval(carried, 's1')?.head_oid, APPROVED);
});
