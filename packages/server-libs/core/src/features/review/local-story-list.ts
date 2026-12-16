/**
 * The local stories the review inbox lists (`once-upon local`: a branch's story before any PR), built in the last STORY_DAYS
 * days and kept like the PR stories (review.json, position.json, reads). A story an earlier version made for a turn of the
 * retired turn capture (its meta names a `turn`) is left out.
 */
import path from 'node:path';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { readMeta, storyRepo, stateKeyOf } from '@once-upon-a-diff/stories/meta';
import { readReads } from '@once-upon-a-diff/stories/reads';
import {
  approvalAtTip,
  isDecided,
  isLapsed,
  markOf,
  type TipReader,
} from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import {
  builtOf,
  isLocalStory,
  localInboxStory,
  localRefs,
  type ListedStory,
  type LocalEntry,
  type LocalFacts,
} from './local-entry-fields.ts';
export { isLocalStory, type LocalEntry } from './local-entry-fields.ts';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { STORY_DAYS, latestOf, type StoredStoryList, type StoryLister } from './story-list-base.ts';

interface LocalReaders {
  /** where a story's ref is, when the caller keeps tips (the board's build, which must not run git); default: ask git */
  tips?: TipReader;
  /** a checkout's repo, when the caller already has the answers (the board's build, whose worker thread has no repo cache of its own) */
  repoOf?: (dir: string | null | undefined) => string | null;
}

function localFacts(
  story: ListedStory,
  { cutoff, repo, tips, repoOf }: LocalReaders & { cutoff: number; repo: string | null },
): LocalFacts | null {
  const meta = readMeta(story.dir);
  const built = builtOf(story, meta);
  if (!built || built < cutoff) {
    return null;
  }
  const owner = storyRepo(meta, { known: !!tips, repoOf });
  const repoName =
    typeof meta.repo_name === 'string' && meta.repo_name
      ? meta.repo_name
      : path.basename(story.repo_path || story.dir);
  // a checkout with no GitHub origin is counted, and picked in the repo menu, under its folder name
  if (repo && !sameRepo(owner || repoName, repo)) {
    return null;
  }
  return { meta, built, owner, repoName };
}

function localEntry(
  stories: StoryLister,
  story: ListedStory,
  facts: LocalFacts,
  { now, tips }: { now: number; tips?: TipReader },
): LocalEntry {
  const { meta } = facts;
  const record = readReviewRecord(stories, story.id);
  const reads = readReads(stories.home, stateKeyOf(story.id, meta));
  const position = stories.readState<{ at?: string } | null>(story.id, 'position.json', null);
  const hasDraft = stories.readState(story.id, PR_DRAFT_FILE, null) !== null;
  const approved = approvalAtTip(
    stories,
    story.id,
    { ...meta, repo_path: story.repo_path },
    { now, tipReader: tips },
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
  return {
    story: localInboxStory(story, facts, { approved, shown, seen, hasDraft }),
    dir: story.dir,
    repo_path: story.repo_path,
    ...localRefs(story, meta),
    approval: isLapsed(record?.approval) ? null : (record?.approval ?? null),
    ever_approved: !!record?.approval,
    marked: isDecided(record),
  };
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
  }: LocalReaders & {
    repo?: string | null;
    now?: number;
    /** the stories, when the caller listed them already (a build lists once) */
    list?: StoredStoryList;
  } = {},
): LocalEntry[] {
  const cutoff = now - STORY_DAYS * DAY_MS;
  const found: LocalEntry[] = [];
  for (const story of list) {
    if (!isLocalStory(story)) {
      continue;
    }
    const facts = localFacts(story, { cutoff, repo, tips, repoOf });
    if (facts) {
      found.push(localEntry(stories, story, facts, { now, tips }));
    }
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
