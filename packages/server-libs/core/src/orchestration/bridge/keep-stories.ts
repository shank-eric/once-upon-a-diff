/*
 * Story folders of landed work that sit at the home's root (where worktree-cleanup.sh used to move them) go under
 * <home>/kept-stories/ (stories/src/placement.ts), `doctor --fix`. Only a story whose work landed moves: a card of it landed, its
 * merged.json says merged, or a check marked it done. The readers look in both places (StoryStore.dirs), so the move is safe in
 * any order, and an index entry that points at the old folder is rewritten.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { moveDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { isLanded } from '@once-upon-a-diff/state/queues/backlog/card-state';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import {
  RESERVED_IDS,
  indexStory,
  keptDirOf,
  readIndex,
} from '@once-upon-a-diff/stories/placement';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { isAutoMark } from '@once-upon-a-diff/stories/story-state';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';

/** merged.json lives with the story's state, not in its folder; only a merge counts, not a PR closed with its branch gone. */
function isMergedStory(stories: StoryStore, id: string): boolean {
  return stories.readState<{ why?: string } | null>(id, 'merged.json', null)?.why === 'merged';
}

/** The ids of the story folders at the home's root whose work landed, and the count of those that have not. */
export function landedRootStories(home: string): { landed: string[]; open: number } {
  const stories = new StoryStore({ home });
  const landedCards = new Set(
    new BacklogStore(home)
      .items()
      .flatMap((item) => (item.story && isLanded(item) ? [item.story] : [])),
  );
  const landed: string[] = [];
  let open = 0;
  for (const { id, dir } of stories.dirs()) {
    if (path.dirname(dir) !== home || RESERVED_IDS.includes(id) || !STORY_ID_RE.test(id)) {
      continue;
    }
    const marked = isAutoMark(readReviewRecord(stories, id)?.mark?.by);
    if (landedCards.has(id) || marked || isMergedStory(stories, id)) {
      landed.push(id);
    } else {
      open += 1;
    }
  }
  return { landed, open };
}

/** Moves the landed root stories to kept-stories/ (nothing with `dryRun`); the ids moved. A folder whose place there is taken stays. */
export function keepLandedStories(home: string, dryRun = false): string[] {
  const moved: string[] = [];
  for (const id of landedRootStories(home).landed) {
    const from = path.join(home, id);
    const kept = keptDirOf(home, id);
    if (!isStoryDir(from) || existsSync(kept)) {
      continue;
    }
    if (dryRun || moveDir(from, kept)) {
      moved.push(id);
      if (!dryRun && readIndex(home)[id] === from) {
        indexStory(home, id, kept);
      }
    }
  }
  return moved;
}
