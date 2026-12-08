/*
 * What a backup of the home copies: an allow-list, so a new file is never copied by surprise (the token above all). Top-level
 * files and folders named here are copied; a top-level folder that is neither here nor a bridge folder is a story folder and
 * is copied too. Everything else (the token, locks, bridge.*, caches, logs, `.bak` files) is left out.
 */
import { RESERVED_IDS } from '@once-upon-a-diff/stories/placement';
import { entriesIn, filesUnder } from '@once-upon-a-diff/adapters/stores/fs/backup-files';
import path from 'node:path';

export const INCLUDED_FILES: readonly string[] = [
  'backlog.jsonl',
  'agents.jsonl',
  'inbox.jsonl',
  'fixes.json',
  'builds.json',
  'handed.json',
  'stories.json',
  'checkouts.json',
  'config.json',
  'house-rules.md',
  'prefs.json',
  'board-looks.json',
  'story-kinds.json',
  'finished-agents.json',
  'worktree-cleanups.jsonl',
];

/** Bridge folders that hold work nothing can rebuild. */
export const INCLUDED_DIRS: readonly string[] = [
  'archive',
  'state',
  'parts',
  'editor',
  'kept-stories',
];

/** Names in the home that are known and never copied; a file the home gains that is in neither list is reported by `unclassified`. */
export const EXCLUDED_FILES: readonly string[] = [
  'token',
  '.lock',
  'status',
  'statusline',
  'worktrees.json',
  'github-answers.json',
  'extension-seen.json',
  'asking.json',
  'listener-history.json',
  'listener-stops.json',
  'listeners.log',
  'pending-listen',
];
const EXCLUDED_PATTERNS = [/^bridge\./, /\.bak$/, /^cursors/, /\.lock$/, /\.tmp$/];

export const isIncludedFile = (name: string): boolean => INCLUDED_FILES.includes(name);
const isExcludedFile = (name: string): boolean =>
  EXCLUDED_FILES.includes(name) || EXCLUDED_PATTERNS.some((pattern) => pattern.test(name));
/** A top-level folder that is a story's own: not a bridge folder, so the story's id is its name. */
export const isStoryDir = (name: string): boolean => !RESERVED_IDS.includes(name);

/** The files a backup copies, as paths relative to the home, sorted. */
export function backupSources(home: string): string[] {
  const sources: string[] = [];
  for (const entry of entriesIn(home)) {
    if (entry.isFile && isIncludedFile(entry.name)) {
      sources.push(entry.name);
    } else if (entry.isDir && (INCLUDED_DIRS.includes(entry.name) || isStoryDir(entry.name))) {
      sources.push(
        ...filesUnder(path.join(home, entry.name)).map((file) => path.join(entry.name, file)),
      );
    }
  }
  return sources.sort();
}

/** Top-level files in the home that are neither copied nor known to be left out: a new one to decide on. */
export function unclassified(home: string): string[] {
  return entriesIn(home)
    .filter((entry) => entry.isFile && !isIncludedFile(entry.name) && !isExcludedFile(entry.name))
    .map((entry) => entry.name);
}
