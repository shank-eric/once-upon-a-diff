import { runGit } from './git-run.ts';
import { worktreeList, parseWorktreeEntries } from './git-refs.ts';

/** When a commit was committed (its committer date), or null when the checkout has no such commit. */
export function commitTime(repo: string, ref: string): Date | null {
  try {
    const stamp = runGit(repo, ['log', '-1', '--format=%cI', '--end-of-options', ref], {
      quiet: true,
    }).trim();
    return stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp) : null;
  } catch {
    return null;
  }
}

/** The commits reachable from `until` and not from `since`, as `git rev-list since..until` lists them (merges left out when asked). */
export function commitsInRange(
  repo: string,
  since: string,
  until: string,
  { merges = true } = {},
): string[] {
  return runGit(repo, [
    'rev-list',
    ...(merges ? [] : ['--no-merges']),
    '--end-of-options',
    `${since}..${until}`,
  ])
    .split('\n')
    .filter(Boolean);
}

/**
 * A commit's author, author date and message, which a cherry-pick keeps: equal for a commit and its pick, whatever the
 * patch looks like after a conflict-free but context-changing pick. Null for a commit that cannot be read.
 */
export function authorStamp(repo: string, sha: string): string | null {
  try {
    return runGit(repo, [
      'show',
      '-s',
      '--format=%an%x00%ae%x00%at%x00%B',
      '--end-of-options',
      sha,
    ]);
  } catch {
    return null;
  }
}

/**
 * The commit's patch-id (`git patch-id --stable` of its diff against its parent): equal for two commits that make the
 * same change, whatever their sha. Null for a commit with no patch (an empty commit or a merge), so two of those are never
 * taken for the same change. `skip` names files (paths from the repo root) left out of the diff first.
 */
export function patchId(repo: string, sha: string, { skip = [] as string[] } = {}): string | null {
  const diff = runGit(repo, [
    'diff-tree',
    '--root',
    '-p',
    '--no-color',
    '--no-ext-diff',
    '--end-of-options',
    sha,
    ...(skip.length ? ['--', '.', ...skip.map((file) => `:(exclude,literal)${file}`)] : []),
  ]);
  if (!diff.trim()) {
    return null;
  }
  const out = runGit(repo, ['patch-id', '--stable'], { input: diff, quiet: true }).trim();
  return out.split(/\s+/)[0] || null;
}

/**
 * Whether `files` differ between two commits (`from`, `until`) in a checkout. Any git failure (a commit that is gone, a bad sha, no files to look at)
 * counts as changed, so a caller that skips work on "unchanged" never skips it by mistake.
 */
export function filesChanged(repo: string, from: string, until: string, files: string[]): boolean {
  if (!files.length) {
    return true;
  }
  try {
    runGit(repo, ['diff', '--quiet', from, until, '--', ...files], {
      quiet: true,
      timeoutMs: 20000,
    });
    return false;
  } catch {
    return true;
  }
}

/**
 * Forgets the one worktree registered at `dir` whose folder is gone (deleted without `git worktree remove`, which blocks a new
 * add at that path). Touches no other entry; does nothing when git has none there or its folder exists.
 */
export function forgetMissingWorktree(repo: string, dir: string): void {
  const entry = parseWorktreeEntries(worktreeList(repo)).find((one) => one.path === dir);
  if (entry?.prunable) {
    runGit(repo, ['worktree', 'remove', '--force', dir], { quiet: true, timeoutMs: 30000 });
  }
}
