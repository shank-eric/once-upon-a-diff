/**
 * The built PR stories the review inbox lists: every GitHub story the bridge can find
 * (`story.mjs build` puts them in the checkout's .once-upon/ folder), built in the last STORY_DAYS days. The inbox's
 * Open goes to the PR's changes page, where the panel opens. Reviewed (Approve) is the `mark` in the story's
 * review record, <home>/state/<story id>/review.json (stories/src/review-record.ts): {at, by}, where `by` is manual, review
 * or all viewed (github-watcher.ts), and an unmark by hand leaves {at: null, by: manual}, so a record with a mark means the
 * reviewer has decided.
 *
 * Local stories (`once-upon local`: a branch's story before any PR) are listed beside them (localStories), built in the
 * same days and kept the same way (review.json, position.json, reads). A story an earlier version made for a turn of the
 * retired turn capture (its meta names a `turn`) is left out.
 */
import path from 'node:path';
import { DAY_MS, MONTH_DAYS } from '@once-upon-a-diff/terms/retention';
import { REPO_RE, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { readMeta, storyRepo, stateKeyOf } from '@once-upon-a-diff/stories/meta';
import { gitDirOf, headRefOf } from '@once-upon-a-diff/stories/git-dir';
import { readReads } from '@once-upon-a-diff/stories/reads';
import { unwrittenCount } from '@once-upon-a-diff/stories/skeleton';
import { isStoryless } from '@once-upon-a-diff/stories/local-story';
import {
  approvalAtTip,
  isDecided,
  isLapsed,
  markOf,
  type Approval,
  type TipReader,
} from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord, type MarkBy } from '@once-upon-a-diff/stories/review-record';
import { updateReviewRecord } from './review-record.ts';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryStateReader } from '@once-upon-a-diff/stories/types';
import type { InboxLocalStory, InboxStory } from '@once-upon-a-diff/contracts/types';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import { shippedAtMs, shippedPast } from '@once-upon-a-diff/terms/shipped';

/** What a build reads of the stories: their list and state files (`StoryStore`, or the board's preloaded copy of both). */
export type StoryLister = StoryStateReader & { list(): StoredStoryList };

/** What `StoryStore.list` answers: a build lists once and hands it to each reader of the stories. */
export type StoredStoryList = ReturnType<StoryStore['list']>;

/** How long after it was built a PR story stays in the inbox. */
export const STORY_DAYS = MONTH_DAYS;
const MERGED = 'merged.json';

/** The latest of some ISO times, or null when there are none. */
const latestOf = (times: (string | null | undefined)[]): string | null =>
  times
    .filter((time): time is string => !!time && !Number.isNaN(Date.parse(time)))
    .sort((first, second) => Date.parse(first) - Date.parse(second))
    .pop() ?? null;

/** The PR stories (newest first), or only a repo's (owner/name). */
export function prStories(
  stories: StoryLister,
  {
    repo = null,
    now = Date.now(),
    list = stories.list(),
  }: { repo?: string | null; now?: number; list?: StoredStoryList } = {},
): InboxStory[] {
  const cutoff = now - STORY_DAYS * DAY_MS;
  const found: InboxStory[] = [];
  for (const story of list) {
    const number = Number(story.number);
    if (
      story.kind !== 'github' ||
      !story.repo ||
      !REPO_RE.test(story.repo) ||
      !Number.isInteger(number) ||
      number < 1 ||
      (repo && !sameRepo(story.repo, repo))
    ) {
      continue;
    }
    const built = Number(story.version);
    if (!built || built < cutoff) {
      continue;
    }
    // a merged PR (or one closed with its branch deleted) is done: not listed, not counted
    if (stories.readState(story.id, MERGED, null) !== null) {
      continue;
    }
    const unwritten = unwrittenCount(story.dir);
    const state = readReviewRecord(stories, story.id)?.mark;
    const reads = readReads(stories.home, stateKeyOf(story.id, readMeta(story.dir)));
    const position = stories.readState<{ at?: string } | null>(story.id, 'position.json', null);
    const seen = latestOf([
      state?.at,
      position?.at,
      ...Object.values(reads).map((read) => read.at),
    ]);
    found.push({
      id: story.id,
      repo: story.repo,
      number,
      title: story.title || `${story.repo}#${number}`,
      branch: story.head_ref,
      url: prUrl(story.repo, number, 'files'),
      built_at: new Date(built).toISOString(),
      seen_at: seen,
      reviewed_at: state?.at || null,
      reviewed_by: state?.at ? state.by : null,
      ...(story.card && { card: story.card }),
      ...(unwritten && { unwritten }),
    });
  }
  return found.sort(
    (first, second) =>
      second.built_at.localeCompare(first.built_at) || first.id.localeCompare(second.id),
  );
}

/** A local story with what the checks that need git or GitHub (`AutoReview.kickLocal`) look at, which the inbox does not send. */
export interface LocalEntry {
  story: InboxLocalStory;
  /** the story's folder */
  dir: string;
  repo_path: string | null;
  /** where a git read of the story goes (`gitDirOf`): its worktree while there, else its main checkout */
  git_dir: string | null;
  base_oid: string | null;
  head_oid: string | null;
  /** the commit the chapters were told over (meta.json's `told_head_oid`): what you were to review, which `head_oid` follows away from */
  told_head_oid: string | null;
  /** meta.json's `head`: the ref the story follows (HEAD or a branch), for finding where it is now */
  head_ref: string | null;
  /** the record's approval (null once it has lapsed), which the background check lets go of when the head has moved on */
  approval: Approval | null;
  /** the record ever held an approval, lapsed or not */
  ever_approved: boolean;
  /** the story is decided (marked or unmarked by hand or by a check, or approved): the checks leave the story alone */
  marked: boolean;
}

/** A local story, other than one the retired turn capture left. */
export const isLocalStory = (
  story: Pick<ReturnType<StoryStore['list']>[number], 'kind' | 'turn'>,
): boolean => story.kind === 'local' && !story.turn;

/**
 * When a story was told, from meta.json: the folder's newest file time moves whenever a page remakes the diff after
 * HEAD or the base moves, which is not a rebuild. Stories made before built_at was kept fall back to it.
 */
function builtOf(story: { version: string }, meta: { built_at?: unknown }): number {
  const toldAt = Date.parse(typeof meta.built_at === 'string' ? meta.built_at : '');
  return Number.isNaN(toldAt) ? Number(story.version) : toldAt;
}

/**
 * The local stories (newest first), or only a repo's (owner/name), with what the checks look at. A story left by the
 * retired turn capture is not one.
 */
export function localEntries(
  stories: StoryLister,
  {
    repo = null,
    now = Date.now(),
    list = stories.list(),
    tips,
    repoOf,
  }: {
    repo?: string | null;
    now?: number;
    /** the stories, when the caller listed them already (a build lists once) */
    list?: StoredStoryList;
    /** where a story's ref is, when the caller keeps tips (the board's build, which must not run git); default: ask git */
    tips?: TipReader;
    /** a checkout's repo, when the caller already has the answers (the board's build, whose worker thread has no repo cache of its own) */
    repoOf?: (dir: string | null | undefined) => string | null;
  } = {},
): LocalEntry[] {
  const cutoff = now - STORY_DAYS * DAY_MS;
  const found: LocalEntry[] = [];
  for (const story of list) {
    if (!isLocalStory(story)) {
      continue;
    }
    const meta = readMeta(story.dir);
    const built = builtOf(story, meta);
    if (!built || built < cutoff) {
      continue;
    }
    const owner = storyRepo(meta, { known: !!tips, repoOf });
    const repoName =
      typeof meta.repo_name === 'string' && meta.repo_name
        ? meta.repo_name
        : path.basename(story.repo_path || story.dir);
    // a checkout with no GitHub origin is counted, and picked in the repo menu, under its folder name
    if (repo && !sameRepo(owner || repoName, repo)) {
      continue;
    }
    const record = readReviewRecord(stories, story.id);
    const reads = readReads(stories.home, stateKeyOf(story.id, meta));
    const position = stories.readState<{ at?: string } | null>(story.id, 'position.json', null);
    const hasDraft = stories.readState(story.id, PR_DRAFT_FILE, null) !== null;
    const builtAt = new Date(built).toISOString();
    const unwritten = unwrittenCount(story.dir);
    const approved = approvalAtTip(
      stories,
      story.id,
      { ...meta, repo_path: story.repo_path },
      now,
      tips,
    );
    // an approval that counts is shown as the `approved` mark; it goes with the approval (a new commit, or a week), so the
    // story is back in Ready at once instead of when the background check next lapses it
    const shown = markOf(record, approved);
    const seen = latestOf([
      record?.mark?.at,
      approved?.at,
      position?.at,
      ...Object.values(reads).map((read) => read.at),
    ]);
    found.push({
      story: {
        id: story.id,
        repo: owner,
        repo_name: repoName,
        title: story.title || story.id,
        branch: story.branch,
        built_at: builtAt,
        ...(typeof meta.card === 'string' && { card: meta.card }),
        seen_at: seen,
        reviewed_at: shown?.at ?? null,
        reviewed_by: shown?.by ?? null,
        approved_at: approved?.at ?? null,
        approved_head: approved?.head_oid ?? null,
        ...(approved?.via && { approved_via: approved.via }),
        ...(unwritten && { unwritten }),
        ...(isStoryless(story.dir) && { storyless: true as const }),
        ...(hasDraft && { pr_draft: true as const }),
      },
      dir: story.dir,
      repo_path: story.repo_path,
      git_dir: story.repo_path ? gitDirOf({ ...meta, repo_path: story.repo_path }) : null,
      base_oid: typeof meta.base_oid === 'string' ? meta.base_oid : null,
      head_oid: typeof meta.head_oid === 'string' ? meta.head_oid : null,
      told_head_oid: typeof meta.told_head_oid === 'string' ? meta.told_head_oid : null,
      head_ref:
        typeof meta.head === 'string'
          ? headRefOf({ ...meta, repo_path: story.repo_path ?? undefined })
          : null,
      approval: isLapsed(record?.approval) ? null : (record?.approval ?? null),
      ever_approved: !!record?.approval,
      marked: isDecided(record),
    });
  }
  return found.sort(
    (first, second) =>
      second.story.built_at.localeCompare(first.story.built_at) ||
      first.story.id.localeCompare(second.story.id),
  );
}

/** The local stories (newest first), or only a repo's (owner/name). */
export function localStories(
  stories: StoryStore,
  options: { repo?: string | null; now?: number } = {},
): InboxLocalStory[] {
  return localEntries(stories, options).map((entry) => entry.story);
}

/**
 * Whether the id is a listed local story (a local one, not the retired turn capture's, told in the last STORY_DAYS days),
 * the answer `localStory` gives, from the one story's folder: no approval or git work, which a link to the story does not need.
 */
export function isListedLocalStory(stories: StoryStore, id: string, now = Date.now()): boolean {
  const story = stories.get(id);
  if (!story || !isLocalStory(story)) {
    return false;
  }
  const built = builtOf(story, readMeta(story.dir));
  return !!built && built >= now - STORY_DAYS * DAY_MS;
}

/** One local story by id, or null when the id isn't a listed one's. */
export function localStory(stories: StoryStore, id: string): InboxLocalStory | null {
  return localStories(stories).find((story) => story.id === id) || null;
}

/** A PR the board shows as merged (a story whose PR merged, within `days` of it). */
export interface MergedStory {
  id: string;
  repo: string;
  number: number;
  title: string;
  branch: string | null;
  url: string;
  merged_at: string;
  card?: string;
}

/** The stories whose PR merged in the last `hours` hours (the board's `board_done_hours`): merged.json's `merged_at`, else when the bridge noticed. */
export function mergedStories(
  stories: StoryLister,
  {
    hours,
    now = Date.now(),
    list = stories.list(),
  }: { hours: number; now?: number; list?: StoredStoryList },
): MergedStory[] {
  const found: MergedStory[] = [];
  for (const story of list) {
    const done = stories.readState<{ at?: string; why?: string; merged_at?: string | null } | null>(
      story.id,
      MERGED,
      null,
    );
    const number = Number(story.number);
    if (
      !done ||
      done.why !== 'merged' ||
      story.kind !== 'github' ||
      !story.repo ||
      !REPO_RE.test(story.repo) ||
      !number
    ) {
      continue;
    }
    const mergedMs = shippedAtMs(done.merged_at, done.at);
    if (Number.isNaN(mergedMs) || shippedPast(mergedMs, now, hours)) {
      continue;
    }
    found.push({
      id: story.id,
      repo: story.repo,
      number,
      title: story.title || `${story.repo}#${number}`,
      branch: story.head_ref,
      url: prUrl(story.repo, number),
      merged_at: new Date(mergedMs).toISOString(),
      ...(story.card && { card: story.card }),
    });
  }
  return found;
}

/** Whether the reviewer or a check has decided about the story (marked or unmarked by hand or by the auto-check, or approved). */
export function storyHasState(stories: StoryStore, id: string): boolean {
  return isDecided(readReviewRecord(stories, id));
}

/**
 * Marks a story reviewed (the default) or not. An unmark is kept, so the auto-check leaves the story alone. `headOid` is the
 * commit a local story was at (null for a PR story, which has no cheap head). The story's approval is left as it is.
 */
export function markStoryReviewed(
  stories: StoryStore,
  id: string,
  reviewed = true,
  reason: MarkBy = 'manual',
  headOid: string | null = null,
): void {
  updateReviewRecord(stories, id, (record) => {
    record.mark = reviewed
      ? { at: new Date().toISOString(), by: reason, head_oid: headOid }
      : { at: null, by: 'manual', head_oid: headOid };
  });
}

/** Remembers the PR has merged (or was closed and its branch deleted), which drops its story from the inbox. */
export function markStoryDone(
  stories: StoryStore,
  id: string,
  why: 'merged' | 'closed, branch deleted',
  mergedAt: string | null = null,
): void {
  stories.writeState(id, MERGED, { at: new Date().toISOString(), why, merged_at: mergedAt });
}
