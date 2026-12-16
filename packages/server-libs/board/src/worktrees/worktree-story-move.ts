/**
 * The move of a worktree's stories to the once-upon home that Clean up makes before git deletes the worktree: every place
 * is checked first, a local story is given the repo and checkout it would lose with the worktree, and any failure puts
 * everything back.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { moveDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import {
  KEPT_STORIES,
  RESERVED_IDS,
  indexStory,
  readIndex,
  realPathOf,
} from '@once-upon-a-diff/stories/placement';
import { folderOf, isStoryFolder, isThere, STORIES } from './worktree-stories.ts';

/** Why `.once-upon/<id>` cannot go to <home>/<id>, or null when its place is free. */
function placeProblem(home: string, id: string): string | null {
  if (RESERVED_IDS.includes(id)) {
    return `${id} is a name the once-upon home keeps for itself`;
  }
  const taken = [path.join(home, id), path.join(home, KEPT_STORIES, id)].find(isThere);
  return taken ? `${taken} already exists` : null;
}

/** Where stories.json puts the story somewhere other than this worktree, when that is still a story folder. */
function indexedElsewhere(home: string, worktree: string, id: string): string | null {
  const indexed = readIndex(home)[id];
  const here = realPathOf(folderOf(worktree, id));
  return indexed && isStoryDir(indexed) && realPathOf(indexed) !== here ? indexed : null;
}

const trackedProblem = (tracked: string[], id: string): string | null => {
  const file = tracked.find((one) => one.startsWith(`${STORIES}/${id}/`));
  return file ? `it holds a file git tracks (${file})` : null;
};

/** Why `.once-upon/<id>` cannot go to the home, or null. */
function problemOf(home: string, worktree: string, id: string, tracked: string[]): string | null {
  if (!isStoryFolder(worktree, id)) {
    return 'it is no longer a story folder there';
  }
  const elsewhere = indexedElsewhere(home, worktree, id);
  return (
    trackedProblem(tracked, id) ??
    (elsewhere ? `stories.json puts it in ${elsewhere}, which is still a story` : null) ??
    placeProblem(home, id)
  );
}

const TAIL = 'nothing was moved and the worktree is untouched';

const cannotMove = (id: string, why: string, stuck: string[] = []): BoardError =>
  new BoardError(
    409,
    `story ${id} cannot be moved to your once-upon home: ${why}; ${
      stuck.length
        ? `${stuck.length === 1 ? 'story' : 'stories'} now in your once-upon home, not put back: ${stuck.join(', ')}.`
        : `${TAIL}.`
    }`,
  );

class StoryFailure extends Error {
  id: string;
  constructor(id: string, why: string) {
    super(why);
    this.id = id;
  }
}

/** Runs a step for each story; a step that throws becomes a failure naming its story. */
function eachStory(ids: string[], step: (id: string) => void): void {
  for (const id of ids) {
    try {
      step(id);
    } catch (err) {
      throw new StoryFailure(id, (err as Error).message);
    }
  }
}

export interface MoveOptions {
  /** the repo and main checkout a local story without them is given, as the scanner knows them */
  repo?: string | null;
  checkout?: string | null;
  /** the files git tracks under `.once-upon/` (a story holding one is refused) */
  tracked?: string[];
  mover?: (from: string, to: string) => boolean;
}

type Meta = Record<string, unknown>;
interface Undo {
  moved: string[];
  written: { id: string; before: Meta }[];
}

/** Writes a local story's missing repo and checkout into its meta.json, keeping what was there for the undo. */
function fillMeta(worktree: string, id: string, { repo, checkout }: MoveOptions, undo: Undo): void {
  const file = path.join(folderOf(worktree, id), 'meta.json');
  const before = JSON.parse(readFileSync(file, 'utf8')) as Meta;
  const fill = {
    ...(before.repo || !repo ? {} : { repo }),
    ...(before.checkout || !checkout ? {} : { checkout }),
  };
  if (before.kind === 'local' && Object.keys(fill).length) {
    writeJsonAtomic(file, { ...before, ...fill });
    undo.written.push({ id, before });
  }
}

/** Puts the moved folders and the written meta.json files back; the ids that could not go back (they stay in the home). */
function putBack(
  home: string,
  worktree: string,
  { moved, written }: Undo,
  mover: (from: string, to: string) => boolean,
): string[] {
  const stuck = moved.filter((id) => !mover(path.join(home, id), folderOf(worktree, id)));
  written
    .filter(({ id }) => !stuck.includes(id))
    .forEach(({ id, before }) =>
      writeJsonAtomic(path.join(folderOf(worktree, id), 'meta.json'), before),
    );
  return stuck;
}

/** Makes stories.json say what is on disk after a failed move: a story that is back where it was, a story stuck in the home. */
function reindex(
  home: string,
  ids: string[],
  before: Record<string, string>,
  stuck: string[],
): void {
  for (const id of ids) {
    const place = stuck.includes(id) ? path.join(home, id) : before[id];
    if (place) {
      indexStory(home, id, place);
    }
  }
}

/**
 * Moves each story of the worktree to <home>/<id> and records the place in stories.json (what the story store looks ids up
 * in); the ids moved. A story whose place is taken, that stories.json puts elsewhere, that holds a tracked file or that
 * cannot be moved or filled refuses all of them: every place is checked before the first move, and a failure puts
 * everything back (the error names a story that could not go back). The move is a rename, which a different disk refuses
 * without touching the source.
 */
export function moveStories(
  home: string,
  worktree: string,
  ids: string[],
  options: MoveOptions = {},
): string[] {
  const mover = options.mover ?? moveDir;
  for (const id of ids) {
    const problem = problemOf(home, worktree, id, options.tracked ?? []);
    if (problem) {
      throw cannotMove(id, problem);
    }
  }
  const undo: Undo = { moved: [], written: [] };
  const before = readIndex(home);
  try {
    eachStory(ids, (id) => fillMeta(worktree, id, options, undo));
    eachStory(ids, (id) => {
      if (!mover(folderOf(worktree, id), path.join(home, id))) {
        throw new Error(`the folder could not be moved to ${path.join(home, id)}`);
      }
      undo.moved.push(id);
    });
    eachStory(ids, (id) => indexStory(home, id, path.join(home, id)));
  } catch (err) {
    const stuck = putBack(home, worktree, undo, mover);
    reindex(home, ids, before, stuck);
    throw cannotMove((err as StoryFailure).id, (err as Error).message, stuck);
  }
  return undo.moved;
}
