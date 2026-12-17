/** Reading a folder for worktrees: the hidden marker, the ignored paths worth naming, real paths and the folders that hold a .git. */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * A file of this name in a worktree's git dir keeps the worktree off the board. scripts/deploy-local.sh writes it in
 * its own reusable deploy worktree; any tool that owns a worktree the board should not list can do the same.
 */
export const HIDDEN_MARKER = 'once-upon-hidden';

/** Whether a linked worktree's git dir (named by the `gitdir:` line of its .git file) has the hidden marker. */
export function hiddenWorktree(dir: string): boolean {
  try {
    const line = /^gitdir:\s*(.+)$/m.exec(readFileSync(path.join(dir, '.git'), 'utf8'));
    return !!line && existsSync(path.join(path.resolve(dir, line[1].trim()), HIDDEN_MARKER));
  } catch {
    return false;
  }
}

/** Folders and files that are ignored because they are rebuilt (caches, build output, dependencies): not worth naming. */
const REGENERABLE_FOLDERS = new Set([
  'node_modules',
  '.output',
  'dist',
  'build',
  '.turbo',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.parcel-cache',
  '.vite',
  '__pycache__',
  'target',
  '.gradle',
  'tmp',
  '.yarn',
  '.pnp',
  '.wxt',
  '.eslintcache',
]);
const REGENERABLE_FILE =
  /(^|\/)(\.DS_Store|\.eslintcache|\.prettiercache)$|\.(tsbuildinfo|log)$|^\.husky\/_(\/|$)/;
const MAX_IGNORED = 30;

/** Ignored paths from `git status --ignored=matching` lines (`!! path`) that are not rebuilt, sorted and capped. */
export function irreplaceableIgnored(lines: string[]): string[] {
  const found = lines
    .filter((line) => line.startsWith('!! '))
    .map((line) => line.slice(3).trim().replace(/^"|"$/g, ''))
    .filter(
      (name) =>
        !!name &&
        !name.split('/').some((part) => REGENERABLE_FOLDERS.has(part)) &&
        !REGENERABLE_FILE.test(name),
    );
  return found.sort().slice(0, MAX_IGNORED);
}

export const real = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

/** Folders at most `depth` levels down that hold a .git (a repo's main checkout), not looking inside one or inside node_modules. */
export async function foldersWithGit(dir: string, depth: number): Promise<string[]> {
  const holds = async (folder: string) => {
    try {
      statSync(path.join(folder, '.git'));
      return true;
    } catch {
      return false;
    }
  };
  if (await holds(dir)) {
    return [dir];
  }
  if (depth < 1) {
    return [];
  }
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter(
        (child) =>
          child.isDirectory() && child.name !== 'node_modules' && !child.name.startsWith('.'),
      )
      .map((child) => child.name);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    found.push(...(await foldersWithGit(path.join(dir, name), depth - 1)));
  }
  return found;
}
