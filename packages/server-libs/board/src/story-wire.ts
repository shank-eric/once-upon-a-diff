import type { StoredStoryList } from '@once-upon-a-diff/core/features/review/story-lists';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryStateReader } from '@once-upon-a-diff/stories/types';
import { isLocalStory } from '@once-upon-a-diff/core/features/review/story-lists';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { repoOfCheckoutKnown } from '@once-upon-a-diff/foundation/repos';

/** The state files of a story the build reads (story-lists.ts and the review record). */
const STORY_STATE_FILES = ['merged.json', 'position.json', 'review.json', PR_DRAFT_FILE];

/** The stories a build reads: their list and the state files it asks for, read once. A file not read here answers its fallback. */
export interface StoryRecords extends StoryStateReader {
  list(): StoredStoryList;
  /** the GitHub repo of a local story's checkout, as the main thread knew it when the build began */
  repoOf(dir: string | null | undefined): string | null;
}

/** The stories a build reads as plain data: the list and the state files read once (what a worker thread is sent). */
export interface StoryWire {
  home: string;
  list: StoredStoryList;
  states: Map<string, unknown>;
  /** each local story's checkout (meta.json's repo_path) and its repo, resolved on the main thread: a worker's own repo cache starts empty */
  repos: Map<string, string | null>;
}

/** Lists the stories and reads their state files once. */
export function readStoryWire(stories: StoryStore): StoryWire {
  const list = stories.list();
  const states = new Map<string, unknown>();
  for (const story of list) {
    for (const name of STORY_STATE_FILES) {
      states.set(`${story.id}\0${name}`, stories.readState(story.id, name, null));
    }
  }
  const repos = new Map<string, string | null>();
  for (const story of list) {
    if (isLocalStory(story)) {
      const { repo_path: checkout } = readMeta(story.dir);
      if (checkout && !repos.has(checkout)) {
        repos.set(checkout, repoOfCheckoutKnown(checkout));
      }
    }
  }
  return { home: stories.home, list, states, repos };
}

/** A later pass asks again for the repos that were unknown (null) on the pass before: a checkout's repo may have been learned since. */
export function refreshedStoryWire(wire: StoryWire): StoryWire {
  const repos = new Map(wire.repos);
  for (const [checkout, repo] of repos) {
    if (repo === null) {
      repos.set(checkout, repoOfCheckoutKnown(checkout));
    }
  }
  return { ...wire, repos };
}

/** The records of a build whose stories are read in the worker: the main thread's copy of the facts has none, and asking it is a bug. */
const STORIES_IN_WORKER: StoryRecords = {
  home: '',
  list: () => {
    throw new Error('the stories of this build are read in the worker (FactsWire.stories is null)');
  },
  repoOf: () => null,
  readState: () => {
    throw new Error('the stories of this build are read in the worker (FactsWire.stories is null)');
  },
};

/** The records a build reads, over their plain data. */
export function storyRecordsOf(wire: StoryWire | null): StoryRecords {
  if (!wire) {
    return STORIES_IN_WORKER;
  }
  return {
    home: wire.home,
    list: () => wire.list,
    repoOf: (dir) => (dir ? (wire.repos.get(dir) ?? null) : null),
    readState: <T>(id: string, name: string, fallback: T) =>
      (wire.states.get(`${id}\0${name}`) as T | null | undefined) ?? fallback,
  };
}

/** Lists the stories and reads their state files once, for the build. */
export function loadStoryRecords(stories: StoryStore): StoryRecords {
  return storyRecordsOf(readStoryWire(stories));
}
