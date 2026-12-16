import path from 'node:path';
import { folderPathsIn } from '@once-upon-a-diff/adapters/stores/fs/files';
import { isServableStoryDir } from '@once-upon-a-diff/stories/meta';
import {
  KEPT_STORIES,
  indexProblem,
  indexStory,
  readIndex,
  recordedKinds,
  setAsideBrokenIndex,
} from '@once-upon-a-diff/stories/placement';

export interface IndexRepair {
  missing: string[];
  dead: string[];
  unreadable: boolean;
  readError: string | null;
  /** The recorded story ids (story-kinds.json) with no entry in stories.json and no home folder: in a checkout, or gone. */
  notFound: number;
}

type EntryState = 'ok' | 'missing' | 'dead';

function entryState(home: string, id: string, entry: string | undefined, dir: string): EntryState {
  if (entry === dir) {
    return 'ok';
  }
  if (typeof entry !== 'string' || !entry) {
    return 'missing';
  }
  return isServableStoryDir(home, id, entry) ? 'ok' : 'dead';
}

/**
 * The one scan of the story folders: the home's kept-stories/ and root, a kept one first (a move is a rename, so a folder in
 * both places is an old root copy). Only the repair below reads it; the readers go through stories.json.
 */
export function homeStoryFolders(home: string): { id: string; dir: string }[] {
  const seen = new Map<string, string>();
  const folders = [...folderPathsIn(path.join(home, KEPT_STORIES)), ...folderPathsIn(home)];
  for (const dir of folders) {
    const id = path.basename(dir);
    if (!seen.has(id) && isServableStoryDir(home, id, dir)) {
      seen.set(id, dir);
    }
  }
  return [...seen].map(([id, dir]) => ({ id, dir }));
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
    return {
      missing: [],
      dead: [],
      unreadable: false,
      readError: (error as Error).message,
      notFound: 0,
    };
  }
  const index = readIndex(home);
  const missing: string[] = [];
  const dead: string[] = [];
  const folders = homeStoryFolders(home);
  const todo = folders.filter(({ id, dir }) => {
    const state = entryState(home, id, index[id], dir);
    if (state !== 'ok') {
      (state === 'missing' ? missing : dead).push(id);
    }
    return state !== 'ok';
  });
  const found = new Set(folders.map(({ id }) => id));
  const notFound = Object.keys(recordedKinds(home)).filter(
    (id) => !found.has(id) && !(id in index),
  ).length;
  if (write) {
    setAsideBrokenIndex(home);
    for (const { id, dir } of todo) {
      indexStory(home, id, dir);
    }
  }
  return { missing, dead, unreadable, readError: null, notFound };
}
