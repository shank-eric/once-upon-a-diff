/**
 * What a follow carries from the local story to the PR's story, and the note it keeps so a follow that stops between
 * publishing and carrying is finished by the next pass (orchestration/bridge/follow-pr.ts says why).
 */
import { freshApprovalOf, readApproval } from '@once-upon-a-diff/stories/story-state';
import type { Reads } from '@once-upon-a-diff/stories/reads';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { prMatchOf, type Range } from '../../features/review/follow-pr.ts';
import { updateReviewRecord } from '../../features/review/review-record.ts';

/** The local story's note of a follow it has begun: what the PR story was published over, and whether the approval goes with it. */
const FOLLOW_FILE = 'follow.json';

export interface Begun {
  repo: string;
  number: number;
  /** the PR's head the story was published over */
  head: string;
  /** whether the local story's approval is carried (it was given for the change the PR carries) */
  approve: boolean;
  /** the follow ran to its end: the PR story has the state, the local story is retired */
  done?: boolean;
}

const readBegun = (stories: StoryStore, id: string): Begun | null =>
  stories.readState<Begun | null>(id, FOLLOW_FILE, null);

/** The follow of this PR that published its story and did not finish, or null. */
export function unfinished(
  stories: StoryStore,
  id: string,
  repo: string,
  number: number,
): Begun | null {
  const begun = readBegun(stories, id);
  return begun && !begun.done && begun.repo === repo && begun.number === number ? begun : null;
}

/** The reads that still name the commit the story was told at, moved to the PR's head: a read at any other commit, or against a base from before the rebase, would be compared across it. */
function readsAtPrHead(reads: Reads, toldHead: string, prHead: string): Reads {
  const out: Reads = {};
  for (const [key, read] of Object.entries(reads)) {
    const shas = [read.head_sha, read.story_head].filter(Boolean);
    if (shas.every((sha) => sha === toldHead)) {
      const { base_sha: _base, ...rest } = read;
      out[key] = {
        ...rest,
        head_sha: read.head_sha && prHead,
        story_head: read.story_head && prHead,
      };
    }
  }
  return out;
}

/**
 * The PR story's own state gets what was read (read.json, under the PR's state key, at the PR's head), where you were
 * (position.json, under the story's id) and the approval as a reviewed mark (review.json, likewise) when it goes with the
 * follow; never over what its own has, so it can run again. The position is stamped now: publishing is not a rebuild you
 * have yet to see, and a story built after you last looked would read as unread. The local viewed marks are not carried: a PR
 * story's Viewed marks are GitHub's, so every file reads as unviewed.
 */
function carryState(
  stories: StoryStore,
  localId: string,
  prStory: { id: string; key: string },
  carry: { toldHead: string; prHead: string; approve: boolean; now: Date },
): void {
  const { toldHead, prHead, approve, now } = carry;
  const reads = readsAtPrHead(
    stories.readState<Reads>(localId, 'read.json', {}) ?? {},
    toldHead,
    prHead,
  );
  if (Object.keys(reads).length && stories.readState(prStory.key, 'read.json', null) === null) {
    stories.writeState(prStory.key, 'read.json', reads);
  }
  const where = { ...stories.readState<Record<string, unknown>>(localId, 'position.json', {}) };
  delete where.url; // the local page's address
  if (Object.keys(where).length && stories.readState(prStory.id, 'position.json', null) === null) {
    stories.writeState(prStory.id, 'position.json', { ...where, at: now.toISOString() });
  }
  const approval = approve ? readApproval(stories, localId) : null;
  if (approval) {
    updateReviewRecord(stories, prStory.id, (record) => {
      record.mark ??= { at: approval.at, by: 'manual' };
    });
  }
}

/** Whether the local story's approval was given for the change the PR carries: fresh, and its own range (not the told one, which a retell moves over new code) is the PR's. */
export function approvalCarries(
  stories: StoryStore,
  local: { id: string; checkout: string },
  pr: Range,
  now: Date,
): boolean {
  const approval = freshApprovalOf(stories, local.id, now.getTime());
  if (!approval) {
    return false;
  }
  if (approval.head_oid === pr.head) {
    return true;
  }
  const match =
    approval.base_oid &&
    prMatchOf(local.checkout, { base: approval.base_oid, head: approval.head_oid }, pr);
  return match === 'same' || match === 'rebased';
}

/** The PR story has the state and the local story is retired: one write for the approval and the mark, as isDecided reads both. */
export function finishFollow(
  stories: StoryStore,
  local: { id: string; toldHead: string; now: Date },
  prStory: { id: string; key: string },
  begun: Begun,
): void {
  const { id, toldHead, now } = local;
  carryState(stories, id, prStory, { toldHead, prHead: begun.head, approve: begun.approve, now });
  updateReviewRecord(stories, id, (record) => {
    delete record.approval;
    record.mark = { at: now.toISOString(), by: 'pr', head_oid: toldHead };
  });
  stories.writeState(id, FOLLOW_FILE, { ...begun, done: true });
}

/** Notes that a follow is about to publish, so a stop after it is finished by the next pass. */
export const noteBegun = (stories: StoryStore, id: string, begun: Begun): void =>
  stories.writeState(id, FOLLOW_FILE, begun);
