/** What a follow needs to know of the local story and of the PR it follows. */
import { commitOf, mergeBase } from '@once-upon-a-diff/adapters/git';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { prMatchOf } from '../../features/review/follow-pr.ts';
import type { LocalEntry } from '../../features/review/story-lists.ts';

/** What a follow needs of the local story: where its checkout is and the range its chapters were told over (the story's own base and head follow the checkout away from it). */
export interface Told {
  id: string;
  dir: string;
  checkout: string;
  repo: string;
  baseRef: string;
  base: string;
  head: string;
}

export function toldOf(stories: StoryStore, entry: LocalEntry): Told | null {
  const dir = stories.dirOf(entry.story.id);
  const meta = dir ? readMeta(dir) : null;
  const found = {
    id: entry.story.id,
    dir,
    checkout: entry.repo_path,
    repo: entry.story.repo,
    baseRef: meta?.base,
    base: meta?.told_base_oid || meta?.base_oid,
    head: meta?.told_head_oid || meta?.head_oid,
  };
  return Object.values(found).every(Boolean) ? (found as Told) : null;
}

/** The PR's merge-base with the story's base, when the PR's head carries what the story was told over; else null. */
export function carriedBase(told: Told, headOid: string): string | null {
  if (!commitOf(told.checkout, headOid)) {
    return null;
  }
  const base = mergeBase(told.checkout, told.baseRef, headOid);
  const match = prMatchOf(told.checkout, told, { base, head: headOid });
  return match === 'same' || match === 'rebased' ? base : null;
}
