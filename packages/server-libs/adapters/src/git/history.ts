import { runGit } from './git-run.ts';
import { worktreeList, parseWorktreeEntries } from './refs.ts';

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

/** Null for an empty or merge commit, so two are never taken for the same change. */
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

/** any git failure counts as changed, so a caller that skips work on "unchanged" never skips by mistake */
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

export function forgetMissingWorktree(repo: string, dir: string): void {
  const entry = parseWorktreeEntries(worktreeList(repo)).find((one) => one.path === dir);
  if (entry?.prunable) {
    runGit(repo, ['worktree', 'remove', '--force', dir], { quiet: true, timeoutMs: 30000 });
  }
}
