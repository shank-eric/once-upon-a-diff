/**
 * The built PR stories the review inbox lists: every GitHub story the bridge can find
 * (`story.mjs build` puts them in the checkout's .once-upon/ folder), built in the last STORY_DAYS days. The inbox's
 * Open goes to the PR's changes page, where the panel opens. Reviewed (Approve) is the `mark` in the story's
 * review record, <home>/state/<story id>/review.json (stories/src/review-record.ts): {at, by}, where `by` is manual, review
 * or all viewed (github-watcher.ts), and an unmark by hand leaves {at: null, by: manual}, so a record with a mark means the
 * reviewer has decided.
 *
 * Local stories (`once-upon local`: a branch's story before any PR) are listed beside them (localStories, in
 * local-story-list.ts), built in the same days and kept the same way (review.json, position.json, reads).
 */
import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import { REPO_RE, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { readMeta, stateKeyOf } from '@once-upon-a-diff/stories/meta';
import { readReads } from '@once-upon-a-diff/stories/reads';
import { unwrittenCount } from '@once-upon-a-diff/stories/skeleton';
import { isDecided } from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord, type MarkBy } from '@once-upon-a-diff/stories/review-record';
import { updateReviewRecord } from './review-record.ts';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { InboxStory } from '@once-upon-a-diff/contracts/types';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import { shippedAtMs, shippedPast } from '@once-upon-a-diff/terms/shipped';
import {
  MERGED,
  STORY_DAYS,
  latestOf,
  type StoredStoryList,
  type StoryLister,
} from './story-list-base.ts';

export { STORY_DAYS, type StoredStoryList, type StoryLister } from './story-list-base.ts';
export {
  isListedLocalStory,
  isLocalStory,
  localEntries,
  localStories,
  localStory,
  type LocalEntry,
} from './local-story-list.ts';

type ListedStory = StoredStoryList[number];

type RepoStory = ListedStory & { repo: string };

const isRepoStory = (story: ListedStory): story is RepoStory =>
  story.kind === 'github' && !!story.repo && REPO_RE.test(story.repo);

function seenAt(
  stories: StoryLister,
  story: RepoStory,
  markedAt: string | null | undefined,
): string | null {
  const reads = readReads(stories.home, stateKeyOf(story.id, readMeta(story.dir)));
  const position = stories.readState<{ at?: string } | null>(story.id, 'position.json', null);
  return latestOf([markedAt, position?.at, ...Object.values(reads).map((read) => read.at)]);
}

function prEntry(
  stories: StoryLister,
  story: RepoStory,
  number: number,
  built: number,
): InboxStory {
  const unwritten = unwrittenCount(story.dir);
  const state = readReviewRecord(stories, story.id)?.mark;
  return {
    id: story.id,
    repo: story.repo,
    number,
    title: story.title || `${story.repo}#${number}`,
    branch: story.head_ref,
    url: prUrl(story.repo, number, 'files'),
    built_at: new Date(built).toISOString(),
    seen_at: seenAt(stories, story, state?.at),
    reviewed_at: state?.at || null,
    reviewed_by: state?.at ? state.by : null,
    ...(story.card && { card: story.card }),
    ...(unwritten && { unwritten }),
  };
}

function prNumberIn(story: RepoStory, repo: string | null): number | null {
  const number = Number(story.number);
  const isPrNumber = Number.isInteger(number) && number >= 1;
  return isPrNumber && !(repo && !sameRepo(story.repo, repo)) ? number : null;
}

function listedPr(
  stories: StoryLister,
  story: RepoStory,
  { repo, cutoff }: { repo: string | null; cutoff: number },
): { number: number; built: number } | null {
  const number = prNumberIn(story, repo);
  const built = Number(story.version);
  if (number === null || !built || built < cutoff) {
    return null;
  }
  // a merged PR (or one closed with its branch deleted) is done: not listed, not counted
  return stories.readState(story.id, MERGED, null) === null ? { number, built } : null;
}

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
    if (!isRepoStory(story)) {
      continue;
    }
    const listed = listedPr(stories, story, { repo, cutoff });
    if (!listed) {
      continue;
    }
    found.push(prEntry(stories, story, listed.number, listed.built));
  }
  return found.sort(
    (first, second) =>
      second.built_at.localeCompare(first.built_at) || first.id.localeCompare(second.id),
  );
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

function mergedEntry(story: RepoStory, number: number, mergedMs: number): MergedStory {
  return {
    id: story.id,
    repo: story.repo,
    number,
    title: story.title || `${story.repo}#${number}`,
    branch: story.head_ref,
    url: prUrl(story.repo, number),
    merged_at: new Date(mergedMs).toISOString(),
    ...(story.card && { card: story.card }),
  };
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
    if (!isRepoStory(story) || !number || done?.why !== 'merged') {
      continue;
    }
    const mergedMs = shippedAtMs(done.merged_at, done.at);
    if (Number.isNaN(mergedMs) || shippedPast(mergedMs, now, hours)) {
      continue;
    }
    found.push(mergedEntry(story, number, mergedMs));
  }
  return found;
}

/** Whether the reviewer or a check has decided about the story (marked or unmarked by hand or by the auto-check, or approved). */
export function storyHasState(stories: StoryStore, id: string): boolean {
  return isDecided(readReviewRecord(stories, id));
}

interface MarkOptions {
  reviewed?: boolean;
  reason?: MarkBy;
  headOid?: string | null;
}

/**
 * Marks a story reviewed (the default) or not. An unmark is kept, so the auto-check leaves the story alone. `headOid` is the
 * commit a local story was at (null for a PR story, which has no cheap head). The story's approval is left as it is.
 */
export function markStoryReviewed(
  stories: StoryStore,
  id: string,
  { reviewed = true, reason = 'manual', headOid = null }: MarkOptions = {},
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
