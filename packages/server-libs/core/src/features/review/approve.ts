// Counts only while the story's head is its head_oid (or carried.from), for APPROVED_DAYS; never touches the story's own mark.
import { updateReviewRecord } from './review-record.ts';
import { carriedNote } from '@once-upon-a-diff/stories/story-carried';
import {
  isLapsed,
  lapsedApproval,
  namesHead,
  readApproval,
} from '@once-upon-a-diff/stories/story-state';
import type { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import type { StoryRef } from '@once-upon-a-diff/stories/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { LocalLapse } from '@once-upon-a-diff/contracts/types';
/** What the event tells a listener about the story. */
export interface ApproveInput {
  id: string;
  ref: StoryRef;
  branch: string | null;
  checkout: string | null;
  base: string | null;
  headOid: string;
  baseOid: string | null;
  /** the story's own head when `headOid` is its branch's tip after a rebase of the story's commits: the approval is recorded as carried from it */
  rebasedFrom?: string;
  /** how `rebasedFrom` moved to `headOid`: `merge` for the default branch merged on top (default `rebase`) */
  carriedVia?: 'rebase' | 'merge';
  /** `push`: the branch was pushed to GitHub, which counts as the approval */
  via?: 'push';
}

export function approveStory(stories: StoryStore, inbox: Inbox, input: ApproveInput): boolean {
  const prior = readApproval(stories, input.id);
  // a lapsed approval is no approval: this one starts fresh, without its `lapsed` or `carried`
  const before = isLapsed(prior) ? null : prior;
  // (a carried approval is also the approval of the story as told at the commit it was first given for)
  if (before && namesHead(before, input.headOid)) {
    return false;
  }
  // the line is checked before anything is saved: a refusal is then an approval that never happened
  const entry = {
    type: 'approved' as const,
    ...input.ref,
    story: input.id,
    branch: input.branch,
    checkout: input.checkout,
    base: input.base,
    head_sha: input.headOid,
    ...(input.via && { via: input.via }),
  };
  inbox.check(entry);
  updateReviewRecord(stories, input.id, (record) => {
    record.approval = {
      at: new Date().toISOString(),
      head_oid: input.headOid,
      base_oid: input.baseOid,
      ...(input.via && { via: input.via }),
      ...(input.rebasedFrom && {
        carried: carriedNote(input.rebasedFrom, '', Date.now(), input.carriedVia ?? 'rebase'),
      }),
    };
  });
  inbox.append(entry);
  return true;
}

/** `lapsed` keeps the approval so a fixer's commit can carry it; an explicit clear deletes it, so it is never carried. */
export function clearApproval(
  stories: StoryStore,
  id: string,
  { lapsed = false, lapse }: { lapsed?: boolean; lapse?: LocalLapse | null } = {},
): boolean {
  return updateReviewRecord(stories, id, (record) => {
    if (!record.approval) {
      return false;
    }
    if (lapsed) {
      record.approval = lapsedApproval(record.approval, lapse);
    } else {
      delete record.approval;
    }
    return true;
  });
}

/** An Update that tells commits the approval does not name (work was done on the approved story): the approval goes, so the story is reviewed again. */
export function clearStaleApproval(
  stories: StoryStore,
  id: string,
  told: string | null | undefined,
): void {
  const approval = readApproval(stories, id);
  if (approval && told && !namesHead(approval, told)) {
    clearApproval(stories, id);
  }
}
