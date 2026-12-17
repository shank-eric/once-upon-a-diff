import { realpathSync } from 'node:fs';
import path from 'node:path';
import { runGit, runGitAsync } from './git-run.ts';

export const revParse = (repo: string, ref: string): string =>
  runGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim();

/**
 * How many commits a branch has that no remote ref holds (the worktree scanner's "unpushed", run from any checkout of the repo), or null
 * when git cannot say (no such folder or branch).
 */
export function unpushedCount(dir: string, branch: string): number | null {
  try {
    const count = Number.parseInt(
      runGit(dir, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes', '--'], {
        quiet: true,
        timeoutMs: 10000,
      }),
    );
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

export type RefTip = { state: 'found'; sha: string } | { state: 'absent' } | { state: 'failed' };

/** Where a ref points: `absent` when git says there is no such ref (exit 1), `failed` when git could not say (no repo, a timeout, a crash). */
export function refTip(repo: string, ref: string, timeoutMs?: number): RefTip {
  try {
    const sha = runGit(
      repo,
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
      { quiet: true, timeoutMs },
    ).trim();
    return sha ? { state: 'found', sha } : { state: 'absent' };
  } catch (error) {
    return (error as { status?: number | null }).status === 1
      ? { state: 'absent' }
      : { state: 'failed' };
  }
}

/** `git worktree list --porcelain` run in a folder (throws when it is no git folder): the worktrees of the repo it belongs to. */
export const worktreeList = (dir: string): string =>
  runGit(dir, ['worktree', 'list', '--porcelain'], { quiet: true, timeoutMs: 10000 });

/** Whether the repo has a local branch of that name (never asks a remote). */
export function hasLocalBranch(repo: string, branch: string): boolean {
  try {
    runGit(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { quiet: true });
    return true;
  } catch {
    return false;
  }
}

/** `git worktree add <dir> <branch>`: checks an existing local branch out in a new worktree folder (throws when git refuses). */
export const worktreeAdd = (repo: string, dir: string, branch: string): string =>
  runGit(repo, ['worktree', 'add', '--quiet', dir, branch], { timeoutMs: 60000 });

/** One linked or main worktree as `git worktree list --porcelain` gives it. */
export interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  /** why git thinks its folder is gone, when it does */
  prunable: string | null;
}

/** The entries of `git worktree list --porcelain` output, the main worktree first. */
export function parseWorktreeEntries(text: string): WorktreeEntry[] {
  const found: WorktreeEntry[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((line) => line.trimEnd());
    const dir = lines.find((line) => line.startsWith('worktree '));
    if (!dir) {
      continue;
    }
    const branch = lines.find((line) => line.startsWith('branch '));
    const head = lines.find((line) => line.startsWith('HEAD '));
    const prunable = lines.find((line) => line === 'prunable' || line.startsWith('prunable '));
    found.push({
      path: dir.slice('worktree '.length).trim(),
      head: head ? head.slice('HEAD '.length).trim() : null,
      branch: branch
        ? branch
            .slice('branch '.length)
            .trim()
            .replace(/^refs\/heads\//, '')
        : null,
      detached: lines.includes('detached'),
      locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
      prunable: prunable ? prunable.slice('prunable'.length).trim() || 'prunable' : null,
    });
  }
  return found;
}

export const linkedWorktrees = <T>(list: T[]): T[] => list.slice(1);

/** A repo's worktrees folder sits next to its checkout: `<repo's parent>/<repo>-worktrees` (AGENTS.md, Git). */
export const worktreesFolderOf = (checkout: string): string => `${checkout}-worktrees`;

/** Whether a folder is in a repo's main checkout (its git dir is the common one); false for a linked worktree and when git cannot say. */
export function isMainCheckout(dir: string): boolean {
  try {
    const [gitDir, common] = runGit(dir, ['rev-parse', '--git-dir', '--git-common-dir'], {
      quiet: true,
      timeoutMs: 3000,
    })
      .trim()
      .split('\n')
      .map((one) => realpathSync(path.resolve(dir, one)));
    return gitDir === common;
  } catch {
    return false;
  }
}

export const topLevel = (repo: string): string =>
  runGit(repo, ['rev-parse', '--show-toplevel']).trim();

/**
 * Makes origin/<branch> the branch's upstream, with no push (after a push of a sha, which sets none). Resolves to whether
 * git took it.
 */
export async function setUpstream(repo: string, branch: string): Promise<boolean> {
  const set = await runGitAsync(repo, [
    'branch',
    `--set-upstream-to=origin/${branch}`,
    '--end-of-options',
    branch,
  ]);
  return set.code === 0;
}

/** The best common ancestor of two refs, as a full sha (throws when they share none). */
export const mergeBase = (repo: string, first: string, second: string): string =>
  runGit(repo, ['merge-base', '--end-of-options', first, second]).trim();

/** The local branches whose tip is exactly this commit, sorted by name. */
function branchesAt(repo: string, oid: string): string[] {
  return runGit(repo, ['for-each-ref', `--points-at=${oid}`, '--format=%(refname)', 'refs/heads'])
    .split('\n')
    .map((line) => line.trim().replace(/^refs\/heads\//, ''))
    .filter(Boolean)
    .sort();
}

/** The local branches that hold this commit (it is their tip or behind it), sorted by name; none when git can't say. */
export function branchesContaining(repo: string, oid: string): string[] {
  try {
    return runGit(repo, ['for-each-ref', `--contains=${oid}`, '--format=%(refname)', 'refs/heads'])
      .split('\n')
      .map((line) => line.trim().replace(/^refs\/heads\//, ''))
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The branch a ref names in the checkout: the current branch for HEAD, the ref itself when it is a local branch
 * (`feat/x` or `refs/heads/feat/x`). Any other ref (a sha of any length, a tag, a remote branch) names the local branch
 * whose tip it resolves to: the only one, else the checkout's current branch when HEAD is that commit, else none, and
 * `ambiguous` lists the branches that tied. Null too for a commit no branch points at.
 */
export function branchOfRef(
  repo: string,
  ref: string,
): { branch: string | null; ambiguous: string[] } {
  if (ref === 'HEAD') {
    return { branch: branchName(repo), ambiguous: [] };
  }
  const name = ref.replace(/^refs\/heads\//, '');
  try {
    runGit(repo, ['show-ref', '--verify', '--quiet', '--end-of-options', `refs/heads/${name}`]);
    return { branch: name, ambiguous: [] };
  } catch {
    // not a local branch: a commit may still be the tip of one
  }
  const oid = revParse(repo, ref);
  const tips = branchesAt(repo, oid);
  if (tips.length === 1) {
    return { branch: tips[0], ambiguous: [] };
  }
  const current = branchName(repo);
  if (tips.length > 1 && current && tips.includes(current) && revParse(repo, 'HEAD') === oid) {
    return { branch: current, ambiguous: [] };
  }
  return { branch: null, ambiguous: tips };
}

export function branchName(repo: string): string | null {
  try {
    return runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim();
  } catch {
    return null;
  }
}

/**
 * A checkout's HEAD commit and its branch (null when HEAD is detached): what an author's finish reads to say what it made. Null when
 * git cannot say (not a checkout, gone, or slower than `timeoutMs`): the caller then goes on with what it was told.
 */
export function worktreeFacts(
  dir: string,
  timeoutMs = 3000,
): { head: string; branch: string | null } | null {
  try {
    const head = runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
      quiet: true,
      timeoutMs,
    }).trim();
    if (!head) {
      return null;
    }
    let branch: string | null = null;
    try {
      branch =
        runGit(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
          quiet: true,
          timeoutMs,
        }).trim() || null;
    } catch {
      // detached
    }
    return { head, branch };
  } catch {
    return null;
  }
}
