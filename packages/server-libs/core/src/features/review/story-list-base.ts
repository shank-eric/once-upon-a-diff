import { MONTH_DAYS } from '@once-upon-a-diff/terms/retention';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryStateReader } from '@once-upon-a-diff/stories/types';

/** What a build reads of the stories: their list and state files (`StoryStore`, or the board's preloaded copy of both). */
export type StoryLister = StoryStateReader & { list(): StoredStoryList };

/** What `StoryStore.list` answers: a build lists once and hands it to each reader of the stories. */
export type StoredStoryList = ReturnType<StoryStore['list']>;

/** How long after it was built a PR story stays in the inbox. */
export const STORY_DAYS = MONTH_DAYS;
export const MERGED = 'merged.json';

/** The latest of some ISO times, or null when there are none. */
export const latestOf = (times: (string | null | undefined)[]): string | null =>
  times
    .filter((time): time is string => !!time && !Number.isNaN(Date.parse(time)))
    .sort((first, second) => Date.parse(first) - Date.parse(second))
    .pop() ?? null;
