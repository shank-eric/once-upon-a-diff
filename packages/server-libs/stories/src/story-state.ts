/*
 * A local story's state, answered in one place: reviewed, approved, lapsed and carried (the card's round is the same kind of
 * module beside card-state.ts: state/queues/backlog/round.ts). The record's format and its parsing stay in review-record.ts;
 * the writers (review/approve.ts, review/carry-approval.ts, the watcher) stay in core and build what they write through the
 * builders here (`lapsedApproval`, `carriedApproval`), so the shape of a lapsed or a carried approval is written once.
 * Callers ask these; none writes `.lapsed`, `.carried` or the automatic-mark set out by hand (the bridge's
 * story-state-guard.test.ts refuses).
 *
 *   reviewed  a PR story is reviewed when it has a done mark. A local story is reviewed only when a check marked it (`pr`,
 *             `delivered`): a hand mark, from an older version, counts for nothing there (`isReviewedStory`). An approval
 *             that counts shows as a derived mark `approved`, which is never stored.
 *   approved  it names the story's head (or, carried, the commit it was first given for), is under APPROVED_DAYS old and has
 *             not lapsed (`approvalOf`); `approvalAtTip` also asks where the ref is now.
 *   lapsed    the background check saw the branch leave the approved commit: it counts for nothing but a rebase, deploy fix or
 *             conflict fix may still carry it (`isCarriableByFixer`), while a rebase carries only one that has not lapsed (`isRebaseCarriable`).
 *   carried   a rebase, a deploy fix or a conflict fix moved the approval: `carriedApproval` and `carriedFrom`.
 *
 * (Not the same word: the board's `moved.carried` and phase.ts `carriedKeys` are about agents, not approvals.)
 */
import { DAY_MS, WEEK_DAYS } from '@once-upon-a-diff/terms/retention';
import { commitOf, isAncestor } from '@once-upon-a-diff/adapters/git';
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

/**
 * Whether a story counts as reviewed: a PR story's own mark; a local story only when a check marked it (`isAutoDone`), never a
 * hand mark or the derived `approved` (an approved story is Ready to ship, not reviewed).
 */
export const isReviewedStory = (story: InboxStory | InboxLocalStory): boolean =>
  'number' in story ? !!story.reviewed_at : isAutoDone(story);

/**
 * When you marked a PR story reviewed by hand (ms), the back-to-you baseline: null for an automatic mark (it carries the time
 * the bridge noticed, so it is not your activity) and for any local story (a hand mark counts for nothing there).
 */
export function handMarkedAt(
  story: Pick<InboxStory | InboxLocalStory, 'reviewed_at' | 'reviewed_by'> | undefined,
  isLocal: boolean,
): number | null {
  return !isLocal && story?.reviewed_at && story.reviewed_by === 'manual'
    ? Date.parse(story.reviewed_at)
    : null;
}

/**
 * Whether the reviewer or a check has decided about the story, so the checks leave it alone: it has a mark (or a hand
 * unmark), or an approval that has not lapsed. A lapsed approval is no decision: the checks may mark the story again.
 */
export const isDecided = (record: ReviewRecord | null): boolean =>
  !!record && (record.mark !== undefined || (!!record.approval && !isLapsed(record.approval)));

/**
 * The done mark to show: the story's own mark when it has one, else its approval (`counted`, the one that still counts)
 * as `approved`, else none.
 */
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

/**
 * Whether an approval names this commit as the story's head: the commit it was given for, or, carried, the commit it was
 * first given for (a story pinned to its told-over commits, `--head <branch>`, keeps that head while the approval moves with
 * the fixer's commits).
 */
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

/**
 * The approval that still counts: it names the story's current head and is under APPROVED_DAYS old. `headOid` is the
 * story's head from its meta.json (kept current while a page polls the story, and by the background check).
 */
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

/**
 * `approvalOf`, also dropped when the story's ref (`meta.head`, in `meta.repo_path`) has left the approved commit.
 * meta.json's head_oid is only as current as the last page poll or background check, so a branch amended or moved
 * since the approval would still read as approved. A ref git can't resolve, or not within TIP_TIMEOUT_MS, leaves the
 * approval alone (the background check lets it go if the branch really moved). The board and the story page both say
 * this, so they agree.
 */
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
  now = Date.now(),
  tipReader: TipReader = tipOf,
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

// ---- carried ----

type StoredApproval = Approval;

/** Whether an approval is one a rebase could carry: it names the base it was given over, has not lapsed and is still fresh. */
export function isRebaseCarriable(
  approval: StoredApproval | null,
  now: number,
): approval is StoredApproval & { base_oid: string } {
  return !!approval?.base_oid && !isLapsed(approval) && approvalFresh(approval, now);
}

/** Whether a rebase, deploy fix or conflict fix may carry the approval: fresh (a lapsed one may still be carried, unlike a rebase's). */
export const isCarriableByFixer = (
  approval: StoredApproval | null | undefined,
  now: number,
): approval is StoredApproval => !!approval && approvalFresh(approval, now);

/** The commit an approval was first given for, through any number of carries. */
export const carriedFrom = (approval: Pick<Approval, 'head_oid' | 'carried'>): string =>
  approval.carried?.from ?? approval.head_oid;

/** The `carried` note of an approval moved from `from` by a run (or a rebase with no run: ''), at `now`. */
export const carriedNote = (
  from: string,
  run: string,
  now: number,
  via?: 'rebase' | 'manual',
): NonNullable<Approval['carried']> => ({
  from,
  at: new Date(now).toISOString(),
  run,
  ...(via && { via }),
});

/**
 * The approval moved to `tip` (`base` its base there): `at` stays the first approval's time, so APPROVED_DAYS counts from it; it
 * is no longer lapsed, and says where it was first given for.
 */
export function carriedApproval(
  approval: Approval,
  {
    tip,
    base,
    run,
    now,
    via,
  }: {
    tip: string;
    base: string | null;
    run: string;
    now: number;
    via?: 'rebase' | 'manual';
  },
): Approval {
  const { lapsed: _lapsed, lapse: _lapse, ...kept } = approval;
  return {
    ...kept,
    head_oid: tip,
    base_oid: base,
    carried: carriedNote(carriedFrom(approval), run, now, via),
  };
}

/**
 * Whether the approved commit is already on the branch's origin (the local `origin/<branch>` ref, shared by every worktree): the
 * approval was spent by the push, so a fixer's commit after it is a later round, reviewed and approved on its own. A missing
 * ref reads as not pushed. A ref left stale by a push from another clone misses the push, and the approval carries as before.
 */
export function isApprovalPushed(repo: string, branch: string, approvedHead: string): boolean {
  const origin = commitOf(repo, `refs/remotes/origin/${branch}`);
  return !!origin && isAncestor(repo, approvedHead, origin);
}
