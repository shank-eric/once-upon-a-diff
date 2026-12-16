import { gitDirOf, headRefOf } from '@once-upon-a-diff/stories/git-dir';
import { unwrittenCount } from '@once-upon-a-diff/stories/skeleton';
import { isStoryless } from '@once-upon-a-diff/stories/local-story';
import { markOf, type Approval } from '@once-upon-a-diff/stories/story-state';
import type { readMeta } from '@once-upon-a-diff/stories/meta';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import type { StoredStoryList } from './story-list-base.ts';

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
export function builtOf(story: { version: string }, meta: { built_at?: unknown }): number {
  const toldAt = Date.parse(typeof meta.built_at === 'string' ? meta.built_at : '');
  return Number.isNaN(toldAt) ? Number(story.version) : toldAt;
}

export type ListedStory = StoredStoryList[number];
export type LocalMeta = ReturnType<typeof readMeta>;
export interface LocalFacts {
  meta: LocalMeta;
  built: number;
  owner: string | null;
  repoName: string;
}
const metaString = (meta: LocalMeta, key: 'base_oid' | 'head_oid' | 'told_head_oid') =>
  typeof meta[key] === 'string' ? meta[key] : null;

export function localRefs(story: ListedStory, meta: LocalMeta) {
  return {
    git_dir: story.repo_path ? gitDirOf({ ...meta, repo_path: story.repo_path }) : null,
    base_oid: metaString(meta, 'base_oid'),
    head_oid: metaString(meta, 'head_oid'),
    told_head_oid: metaString(meta, 'told_head_oid'),
    head_ref:
      typeof meta.head === 'string'
        ? headRefOf({ ...meta, repo_path: story.repo_path ?? undefined })
        : null,
  };
}

function localInboxExtras(
  story: ListedStory,
  { approved, hasDraft }: { approved: Approval | null; hasDraft: boolean },
) {
  const unwritten = unwrittenCount(story.dir);
  return {
    approved_at: approved?.at ?? null,
    approved_head: approved?.head_oid ?? null,
    ...(approved?.via && { approved_via: approved.via }),
    ...(unwritten && { unwritten }),
    ...(isStoryless(story.dir) && { storyless: true as const }),
    ...(hasDraft && { pr_draft: true as const }),
  };
}

export function localInboxStory(
  story: ListedStory,
  { meta, built, owner, repoName }: LocalFacts,
  {
    approved,
    shown,
    seen,
    hasDraft,
  }: {
    approved: Approval | null;
    shown: ReturnType<typeof markOf>;
    seen: string | null;
    hasDraft: boolean;
  },
): InboxLocalStory {
  return {
    id: story.id,
    repo: owner,
    repo_name: repoName,
    title: story.title || story.id,
    branch: story.branch,
    built_at: new Date(built).toISOString(),
    ...(typeof meta.card === 'string' && { card: meta.card }),
    seen_at: seen,
    reviewed_at: shown?.at ?? null,
    reviewed_by: shown?.by ?? null,
    ...localInboxExtras(story, { approved, hasDraft }),
  };
}
