/**
 * The stories in a worktree's .once-upon/ folder: which are real story folders (what scripts/lib/worktree-cleanup.sh
 * accepts: a real folder, not a symlink, with meta.json and chapters.json, under a plain id), what else is there, and
 * what git tracks there.
 */
import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { gitVia } from '@once-upon-a-diff/adapters/git';
import type { Runner } from '@once-upon-a-diff/adapters/os';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';

export const STORIES = '.once-upon';
const SHORT_MS = 10000;

const isPlainFolder = (dir: string): boolean => {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
};

export const isThere = (file: string): boolean => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

export const folderOf = (worktree: string, id: string): string => path.join(worktree, STORIES, id);

/** Whether `.once-upon/<id>` in the worktree is a real story folder. */
export function isStoryFolder(worktree: string, id: string): boolean {
  return (
    STORY_ID_RE.test(id) &&
    isPlainFolder(path.join(worktree, STORIES)) &&
    isPlainFolder(folderOf(worktree, id)) &&
    isStoryDir(folderOf(worktree, id))
  );
}

/** The names in the worktree's .once-upon/ folder, or null when it is not a plain folder or cannot be read. */
function storiesFolderEntries(worktree: string): string[] | null {
  try {
    return isPlainFolder(path.join(worktree, STORIES))
      ? readdirSync(path.join(worktree, STORIES))
      : null;
  } catch {
    return null;
  }
}

const ignoredName = (line: string): string =>
  line.startsWith('!! ') ? line.slice(3).trim().replace(/^"|"$/g, '') : '';

/**
 * `git status --ignored=matching` lines of a worktree with its `.once-upon/` taken out: the ids of its story folders, the
 * lines left, and the names of what else is in `.once-upon/` (listed whole, so the confirm names each and none is filtered).
 */
export function splitStoryFolders(
  worktree: string,
  lines: string[],
): { lines: string[]; stories: string[]; others: string[] } {
  const stories = new Set<string>();
  const rest: string[] = [];
  const others: string[] = [];
  const sort = (id: string, name: string) =>
    isStoryFolder(worktree, id) ? stories.add(id) : others.push(name);
  for (const line of lines) {
    const name = ignoredName(line);
    const [top, id] = name.split('/');
    if (top !== STORIES) {
      rest.push(line);
      continue;
    }
    const children = id ? [id] : storiesFolderEntries(worktree);
    if (!children) {
      others.push(name);
    }
    children?.forEach((child) => sort(child, id ? name : `${STORIES}/${child}`));
  }
  return { lines: rest, stories: [...stories].sort(), others };
}

/** The files git tracks under the worktree's `.once-upon/`, as paths from the worktree. */
export async function trackedInStories(run: Runner, worktree: string): Promise<string[]> {
  const listed = await gitVia(run, worktree, ['ls-files', '-z', '--', STORIES], SHORT_MS);
  if (listed.code !== 0) {
    throw new BoardError(409, `git could not list the tracked files of ${worktree}/${STORIES}`);
  }
  return listed.stdout.split('\0').filter(Boolean);
}

const childOf = (name: string): string => name.split('/')[1] ?? '';

/**
 * What is in the worktree's `.once-upon/` now that is neither in `moved` nor one of `accounted` (the ignored names the
 * confirm showed and the files git tracks, as paths from the worktree).
 */
export function unaccountedStories(
  worktree: string,
  moved: string[],
  accounted: string[],
): string[] {
  const known = new Set([...moved, ...accounted.map(childOf)]);
  return (storiesFolderEntries(worktree) ?? []).filter((child) => !known.has(child)).sort();
}
