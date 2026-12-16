import { StoryStore } from '@once-upon-a-diff/stories/store';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import {
  indexProblem,
  indexStory,
  readIndex,
  setAsideBrokenIndex,
} from '@once-upon-a-diff/stories/placement';

export interface IndexRepair {
  missing: string[];
  dead: string[];
  unreadable: boolean;
  readError: string | null;
}

type EntryState = 'ok' | 'missing' | 'dead';

function entryState(entry: string | undefined, dir: string): EntryState {
  if (entry === dir) {
    return 'ok';
  }
  if (typeof entry !== 'string' || !entry) {
    return 'missing';
  }
  return isStoryDir(entry) ? 'ok' : 'dead';
}

/** A live entry is never repointed, and nothing is written without `write`. */
export function storiesToIndex(
  home: string,
  { write = false }: { write?: boolean } = {},
): IndexRepair {
  let unreadable: boolean;
  try {
    unreadable = indexProblem(home) === 'unreadable';
  } catch (error) {
    return { missing: [], dead: [], unreadable: false, readError: (error as Error).message };
  }
  const index = readIndex(home);
  const missing: string[] = [];
  const dead: string[] = [];
  const todo: { id: string; dir: string }[] = [];
  for (const { id, dir } of new StoryStore({ home }).dirs()) {
    const state = entryState(index[id], dir);
    if (state === 'ok') {
      continue;
    }
    (state === 'missing' ? missing : dead).push(id);
    todo.push({ id, dir });
  }
  if (write) {
    setAsideBrokenIndex(home);
    for (const { id, dir } of todo) {
      indexStory(home, id, dir);
    }
  }
  return { missing, dead, unreadable, readError: null };
}
