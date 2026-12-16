/**
 * Where stories live: in a hidden .once-upon/ folder inside the repo's own
 * checkout, kept out of git by that repo's .git/info/exclude (local-only and
 * never committed, so no .gitignore change and `git status` stays clean).
 *
 *   ~/.once-upon/<id>/                    a local story (it outlives its worktree: meta.json records its repo, branch and
 *                                         main checkout, git-dir.ts) and a story whose repo has no known checkout
 *   <main checkout>/.once-upon/<id>/      a PR story, in the repo's main checkout (worktrees come and go); a local story
 *                                         told before 12/10 sits in its worktree until `doctor --fix` moves it
 *   ~/.once-upon/kept-stories/<id>/       a story that landed and whose worktree was cleaned up (keptDirOf)
 *   ~/.once-upon/stories.json             the index: {id: folder}, the only map from a story id to its folder (no scan)
 *
 * Everything bridge-wide stays in ~/.once-upon: config, prefs, the inbox,
 * builds, and each story's state (viewed files, notes, the panel's step).
 *
 * Every story gets there one way: `once-upon publish` (which once-upon's
 * build runs) or `once-upon local`, through storyDirFor. The checkout is the
 * one the bridge knows for the repo, from local stories, `wait --repo` run in
 * a checkout, checkouts.json, or ~/Development/<name> with that origin.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { checkoutFor } from '@once-upon-a-diff/foundation/repos';
import { homeDir } from '@once-upon-a-diff/foundation/settings';
import {
  ownerOnly,
  ensureDir,
  appendText,
  moveAside,
  fileNamesIn,
} from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson, readJsonChecked } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { updateJson, withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { readStoryKinds, type StoryKind } from '@once-upon-a-diff/contracts/files/story-kinds';
import { runGit } from '@once-upon-a-diff/adapters/git';

export const STORY_FOLDER = '.once-upon';
/** The folder in the home that holds the stories of landed work, so the home's root keeps only what the bridge itself writes. */
export const KEPT_STORIES = 'kept-stories';
/** Names in the home that belong to the bridge: a story id equal to one would take its place. */
export const RESERVED_IDS: readonly string[] = [
  'state',
  'cursors',
  'logs',
  'listeners',
  'statusline',
  'status',
  'editor',
  'archive',
  'usage',
  'reviews',
  'examples',
  'pending-listen',
  'bin',
  'parts',
  KEPT_STORIES,
];

/** Where a landed story's folder goes: <home>/kept-stories/<id>. */
export const keptDirOf = (home: string, id: string): string => path.join(home, KEPT_STORIES, id);
const EXCLUDE_LINE = `/${STORY_FOLDER}/`;

/** The main checkout of the repo dir is in (for a worktree, the checkout its .git belongs to), or dir itself. */
export function mainCheckout(dir: string): string {
  try {
    const common = runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      quiet: true,
    }).trim();
    if (path.basename(common) === '.git') {
      return path.dirname(common);
    }
  } catch {
    /* not a checkout */
  }
  return dir;
}

/** Keep .once-upon/ out of git for this checkout and all its worktrees: one line in the common .git/info/exclude. */
export function excludeStories(dir: string): boolean {
  let common;
  try {
    common = runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      quiet: true,
    }).trim();
  } catch {
    return false;
  }
  const file = path.join(common, 'info', 'exclude');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    text = '';
  }
  if (
    text
      .split('\n')
      .some(
        (line) =>
          line.trim() === EXCLUDE_LINE ||
          line.trim() === `${STORY_FOLDER}/` ||
          line.trim() === STORY_FOLDER,
      )
  ) {
    return true;
  }
  ensureDir(path.dirname(file));
  appendText(
    file,
    `${text && !text.endsWith('\n') ? '\n' : ''}# Once Upon a Diff's stories (local only)\n${EXCLUDE_LINE}\n`,
  );
  return true;
}

/** A path with symlinks resolved, or null when it is not there. */
export const realPathOf = (file: string): string | null => {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
};

/**
 * Whether a story folder is in a checkout (<checkout>/.once-upon/<id>, where a checked-out branch can replace it) rather
 * than in the bridge's own folder (<home>/<id>, where no branch can write). The home is told apart by its path, never by
 * its name: the default home is ~/.once-upon, which is named like a checkout's story folder.
 */
export function inCheckout(dir: string, home: string = homeDir()): boolean {
  const parent = path.dirname(dir);
  if (path.basename(parent) !== STORY_FOLDER) {
    return false;
  }
  const here = realPathOf(parent);
  const homePath = realPathOf(home);
  return !(here && homePath && here === homePath);
}

// ---------- the index
const indexFile = (home: string) => path.join(home, 'stories.json');
const isPlainObject = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** 'unreadable' only for a file that was read and is bad JSON or not a plain object; a read error throws. */
export function indexProblem(home: string): 'unreadable' | null {
  const read = readJsonChecked(indexFile(home));
  return read.kind === 'bad' || (read.kind === 'ok' && !isPlainObject(read.value))
    ? 'unreadable'
    : null;
}
export function readIndex(home: string): Record<string, string> {
  const all = readJson<unknown>(indexFile(home), {});
  return isPlainObject(all) ? all : {};
}
export function setAsideBrokenIndex(home: string): string | null {
  return withLock(indexFile(home), () => (indexProblem(home) ? moveAside(indexFile(home)) : null));
}
export const brokenIndexFiles = (home: string): string[] =>
  fileNamesIn(home).filter((name) => name.startsWith('stories.json.broken-'));
/** Records where a story is. With no scan, a failed write hides the story, so it throws a message that names the repair. */
export function indexStory(home: string, id: string, dir: string): void {
  if (readIndex(home)[id] === dir) {
    return;
  }
  try {
    ensureDir(home);
    withLock(indexFile(home), () => {
      setAsideBrokenIndex(home);
      updateJson(indexFile(home), {} as Record<string, string>, (all) => {
        all[id] = dir;
      });
    });
  } catch (error) {
    throw new Error(
      `story ${id} is at ${dir} but could not be recorded in stories.json (${(error as Error).message}); it is not served until you run: once-upon stories index ${id} ${dir}`,
      { cause: error },
    );
  }
}

// ---------- the kinds
// What kind each story was made as, kept in the bridge's own folder: a story folder in a checkout can be overwritten by a branch
// that tracks files there, so its meta.json cannot be the one to say what it is (meta.ts refusalOf).
const kindsFile = (home: string) => path.join(home, 'story-kinds.json');
export const recordedKinds = (home: string): Record<string, string> =>
  readStoryKinds(readJson<unknown>(kindsFile(home), {})) ?? {};
export const recordedKind = (home: string, id: string): string | null =>
  recordedKinds(home)[id] ?? null;
/** Written under the file's lock: the bridge and the CLI both record kinds, and two at once must both land. */
export function recordKind(home: string, id: string, kind: string): void {
  if (recordedKind(home, id) === kind) {
    return;
  }
  ensureDir(home);
  updateJson(kindsFile(home), {} as Record<string, unknown>, (all) => {
    all[id] = kind;
  });
}

function refuseReserved(id: string): void {
  if (RESERVED_IDS.includes(id)) {
    throw new Error(`"${id}" is a folder of the bridge's own home: pick another story id`);
  }
}

function recordedMainCheckout(home: string, repo: string | null): string | null {
  const recorded = repo ? checkoutFor(home, repo) : null;
  return recorded ? mainCheckout(recorded) : null;
}

function checkoutStoryDir(top: string | null, id: string): string | null {
  if (!top || !existsSync(top) || !excludeStories(top)) {
    return null;
  }
  ownerOnly(path.join(top, STORY_FOLDER)); // PR text and draft comments: the user's alone, whatever the checkout's mode
  const dir = path.join(top, STORY_FOLDER, id);
  ensureDir(dir);
  return dir;
}

/** The folder a new story goes in: <checkout>/.once-upon/<id>, made and excluded, or <home>/<id>. `kind` is recorded for the id. The writer indexes it once the story is written: a refused plan leaves a live entry alone. */
export function storyDirFor(
  home: string,
  id: string,
  options: { checkout?: string | null; repo?: string | null; kind?: StoryKind | null } = {},
): string {
  refuseReserved(id);
  if (options.kind) {
    recordKind(home, id, options.kind);
  }
  const inCheckout = checkoutStoryDir(
    options.checkout || recordedMainCheckout(home, options.repo ?? null),
    id,
  );
  if (inCheckout) {
    return inCheckout;
  }
  const kept = keptDirOf(home, id);
  const dir = existsSync(kept) ? kept : path.join(home, id); // a moved story keeps its place: a new folder at the root would hide it
  ensureDir(dir);
  return dir;
}
