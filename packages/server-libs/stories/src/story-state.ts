import { DAY_MS, WEEK_DAYS } from '@once-upon-a-diff/terms/retention';
import { commitOf } from '@once-upon-a-diff/adapters/git';
import type {
  InboxLocalStory,
  InboxStory,
  LocalLapse,
  ReviewedBy,
} from '@once-upon-a-diff/contracts/types';
import {
  readReviewRecord,
  type Approval,
  type MarkBy,
  type ReviewRecord,
} from './review-record.ts';
import type { StoryMeta, StoryStateReader } from './types.ts';
import { gitDirOf, headRefOf } from './git-dir.ts';

export type { Approval };

// ---- lapsed (first: the other rules ask it) ----

/** Whether the background check let go of the approval: the branch left the approved commit. */
export const isLapsed = (approval: Pick<Approval, 'lapsed'> | null | undefined): boolean =>
  !!approval?.lapsed;

// ---- reviewed ----

/** What marks a local story done without you: its work is on GitHub or in the default branch. */
const AUTO_MARKS: readonly ReviewedBy[] = ['pr', 'delivered'];

/** Whether a done mark is one a check made (`pr`, `delivered`), not one made by hand or by a review. */
export const isAutoMark = (maker: ReviewedBy | null | undefined): boolean =>
  !!maker && AUTO_MARKS.includes(maker);

/** Whether a local story's done mark is one of the automatic ones, so a rebuild since you opened it does not bring it back. */
export const isAutoDone = (story: Pick<InboxLocalStory, 'reviewed_at' | 'reviewed_by'>): boolean =>
  !!story.reviewed_at && isAutoMark(story.reviewed_by);

/** A local story: only a check's mark, never a hand mark or the derived `approved`. A PR story: any mark. */
export const isReviewedStory = (story: InboxStory | InboxLocalStory): boolean =>
  'number' in story ? !!story.reviewed_at : isAutoDone(story);

export function handMarkedAt(
  story: Pick<InboxStory | InboxLocalStory, 'reviewed_at' | 'reviewed_by'> | undefined,
  isLocal: boolean,
): number | null {
  return !isLocal && story?.reviewed_at && story.reviewed_by === 'manual'
    ? Date.parse(story.reviewed_at)
    : null;
}

export const isDecided = (record: ReviewRecord | null): boolean =>
  !!record && (record.mark !== undefined || (!!record.approval && !isLapsed(record.approval)));

export function markOf(
  record: ReviewRecord | null,
  counted: Approval | null,
): { at: string; by: MarkBy | 'approved' } | null {
  if (record?.mark?.at) {
    return { at: record.mark.at, by: record.mark.by };
  }
  return counted ? { at: counted.at, by: 'approved' } : null;
}

// ---- approved ----

/** How long an approved local story with no PR stays approved (and in the board's Ready to ship). */
export const APPROVED_DAYS = WEEK_DAYS;

/** Whether an approval is under APPROVED_DAYS old. */
export const approvalFresh = (found: Pick<Approval, 'at'>, now = Date.now()): boolean => {
  const approvedMs = Date.parse(found.at);
  return !Number.isNaN(approvedMs) && now - approvedMs <= APPROVED_DAYS * DAY_MS;
};

/** the commit it was given for or, carried, the one it was first given for (a pinned story keeps that head) */
export const namesHead = (approval: Approval, headOid: string): boolean =>
  approval.head_oid === headOid || approval.carried?.from === headOid;

/** The record's approval, whether or not it has lapsed or aged out, or null. */
export const readApproval = (stories: StoryStateReader, id: string): Approval | null =>
  readReviewRecord(stories, id)?.approval ?? null;

/** The record's approval when it is under APPROVED_DAYS old, lapsed or not (a lapsed one can still be carried), else null. */
export function freshApprovalOf(
  stories: StoryStateReader,
  id: string,
  now = Date.now(),
): Approval | null {
  const found = readApproval(stories, id);
  return found && approvalFresh(found, now) ? found : null;
}

/** `headOid` is the head from meta.json, kept current by page polls and the background check. */
export function approvalOf(
  stories: StoryStateReader,
  id: string,
  headOid: string | null | undefined,
  now = Date.now(),
): Approval | null {
  const found = readApproval(stories, id);
  if (!found || isLapsed(found) || !headOid) {
    return null;
  }
  return namesHead(found, headOid) && approvalFresh(found, now) ? found : null;
}

/** The longest the board or a page waits on git for where a story's ref is. */
const TIP_TIMEOUT_MS = 3000;
/** How long a ref's answer is kept, so the board's polls and the page's polls share one git call. */
const TIP_KEEP_MS = 2000;
const tips = new Map<string, { at: number; tip: string | null }>();

/** Where a ref is now (null when not known): `tipOf` asks git; the board passes the tips it keeps from background looks. */
export type TipReader = (repo: string, ref: string) => string | null;

/** Forgets the kept answers (a test that moves a branch and asks again at once). */
export const forgetTips = (): void => tips.clear();

/** Where the story's ref is now (null when git can't say, in time), asked once per TIP_KEEP_MS for a checkout and ref. */
function tipOf(repo: string, ref: string): string | null {
  const key = `${repo}\0${ref}`;
  const kept = tips.get(key);
  const asked = Date.now();
  if (kept && asked - kept.at < TIP_KEEP_MS) {
    return kept.tip;
  }
  const tip = commitOf(repo, ref, TIP_TIMEOUT_MS);
  tips.set(key, { at: asked, tip });
  return tip;
}

/** A ref git can't resolve, or not within TIP_TIMEOUT_MS, leaves the approval alone. */
export function approvalAtTip(
  stories: StoryStateReader,
  id: string,
  meta: {
    head_oid?: unknown;
    head?: unknown;
    repo_path?: unknown;
    checkout?: unknown;
    branch?: unknown;
  },
  { now = Date.now(), tipReader = tipOf }: { now?: number; tipReader?: TipReader } = {},
): Approval | null {
  const counted = approvalOf(
    stories,
    id,
    typeof meta.head_oid === 'string' ? meta.head_oid : null,
    now,
  );
  if (!counted || typeof meta.repo_path !== 'string' || typeof meta.head !== 'string') {
    return counted;
  }
  const tip = tipReader(gitDirOf(meta as StoryMeta), headRefOf(meta as StoryMeta));
  return tip && !namesHead(counted, tip) ? null : counted;
}

// ---- lapsed, building ----

/** The approval as the background check leaves it when the branch moved: kept, marked `lapsed`, with what changed when known. */
export const lapsedApproval = (approval: Approval, lapse?: LocalLapse | null): Approval => ({
  ...approval,
  lapsed: true,
  ...(lapse && { lapse }),
});

/** Whether the approval stored now is still the one the background check was asked about: not lapsed, at the same commit. */
export const stillAt = (
  current: Approval | null,
  approval: Pick<Approval, 'head_oid'>,
): current is Approval => !!current && !isLapsed(current) && current.head_oid === approval.head_oid;
