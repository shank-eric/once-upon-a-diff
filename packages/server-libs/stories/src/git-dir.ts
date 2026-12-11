/*
 * Where a local story's git reads go. A local story's folder is in the once-upon home, so it outlives the worktree it was
 * told from. Two fields recorded at tell time say where git is: `repo_path` (the worktree it was told in) and `checkout`
 * (the repo's main checkout, from git's own common dir). A read uses the worktree while it is there, else the main checkout:
 * branches and objects are shared by every worktree of a repo. Nothing here searches a disk or matches a name.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { recordedCheckout, repoOfCheckout, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { homeDir } from '@once-upon-a-diff/foundation/settings';
import { mainCheckout } from './placement.ts';
import type { StoryMeta } from './types.ts';

type Where = Pick<StoryMeta, 'repo_path' | 'checkout' | 'repo' | 'head' | 'branch' | 'head_oid'>;

const isThere = (dir: unknown): dir is string => typeof dir === 'string' && existsSync(dir);
/** A worktree that is still one: its folder has a .git (a folder left behind after a forced cleanup is not a worktree). */
const isWorktree = (dir: unknown): dir is string =>
  isThere(dir) && existsSync(path.join(dir, '.git'));

/**
 * The checkout checkouts.json records for the story's recorded repo, when it is a main checkout of that very repo (its
 * origin names it): what `once-upon wait --repo <repo>` writes, and the way back when meta.checkout is gone.
 */
function recordedCheckoutOf(meta: Pick<StoryMeta, 'repo'>): string | null {
  const dir = meta.repo ? recordedCheckout(homeDir(), meta.repo) : null;
  const sound =
    !!dir && isThere(dir) && mainCheckout(dir) === dir && sameRepo(repoOfCheckout(dir), meta.repo);
  return sound ? dir : null;
}

/** Whether the worktree a story was told in is still on disk. */
export const hasWorktree = (meta: Pick<StoryMeta, 'repo_path'>): boolean =>
  isWorktree(meta.repo_path);

/**
 * The folder a git read of the story goes to: its worktree while that is there, else its recorded main checkout. When
 * neither is there the recorded worktree path comes back and the read fails as a read of a missing repo does.
 */
export function gitDirOf(meta: Pick<StoryMeta, 'repo_path' | 'checkout' | 'repo'>): string {
  if (isWorktree(meta.repo_path)) {
    return meta.repo_path;
  }
  if (isThere(meta.checkout)) {
    return meta.checkout;
  }
  return recordedCheckoutOf(meta) ?? meta.repo_path ?? '';
}

/** The story's main checkout to note in checkouts.json: the recorded one or its live worktree's, never a dead path. */
export function liveCheckoutOf(meta: Pick<StoryMeta, 'repo_path' | 'checkout'>): string | null {
  if (isThere(meta.checkout)) {
    return meta.checkout;
  }
  return isWorktree(meta.repo_path) ? mainCheckout(meta.repo_path) : null;
}

/**
 * The ref a story's head resolves to. A story over HEAD follows its worktree's HEAD; with the worktree gone, the branch it
 * was told on (`refs/heads/<branch>`, recorded at tell time), or its stored head commit when it was told on a detached HEAD.
 */
export function headRefOf(meta: Where): string {
  if (meta.head !== 'HEAD' || hasWorktree(meta) || gitDirOf(meta) === meta.repo_path) {
    return meta.head as string;
  }
  return meta.branch ? `refs/heads/${meta.branch}` : (meta.head_oid ?? 'HEAD');
}

/** The git folder for a verb that reads and refuses with the fix when the story has none (the main checkout is gone too). */
export function requireGitDir(
  id: string,
  meta: Pick<StoryMeta, 'repo_path' | 'checkout' | 'repo'>,
): string {
  const dir = gitDirOf(meta);
  if (isThere(dir) && dir !== meta.repo_path) {
    return dir;
  }
  if (isWorktree(dir)) {
    return dir;
  }
  const repo = meta.repo ?? '<owner/name>';
  throw new Error(
    `story ${id}: its checkout ${meta.checkout ?? meta.repo_path} is gone: run \`once-upon wait --repo ${repo}\` from the repo's main checkout to record it again`,
  );
}

/** The worktree a verb that works in it (fix, build, relay, push) needs, or a refusal with the fix when it is gone. */
export function requireWorktree(id: string, meta: Pick<StoryMeta, 'repo_path' | 'branch'>): string {
  if (isThere(meta.repo_path)) {
    return meta.repo_path;
  }
  const branch = meta.branch ?? '<branch>';
  throw new Error(
    `story ${id}: its worktree ${meta.repo_path} is gone: dispatch the card again (it recreates the worktree from ${branch}), or \`git worktree add\` it, then retry`,
  );
}
