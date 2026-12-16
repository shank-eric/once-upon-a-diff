import { execFile } from 'node:child_process';
import { runGit, runGitAsync } from './git-run.ts';

/** The changed lines of `base..head` per file (the `+` and `-` lines of a no-context diff). */
function changedLines(repo: string, base: string, head: string): Map<string, string[]> {
  const files = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of runGit(repo, [
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    '--end-of-options',
    base,
    head,
  ]).split('\n')) {
    if (line.startsWith('diff --git ')) {
      lines = [];
      files.set(line, lines);
    } else if (/^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line)) {
      lines?.push(line);
    }
  }
  return files;
}

/** How many of `lines` are not in `other` (as a multiset). */
function missingFrom(lines: string[], other: string[]): number {
  const left = new Map<string, number>();
  for (const line of other) {
    left.set(line, (left.get(line) ?? 0) + 1);
  }
  let missing = 0;
  for (const line of lines) {
    const count = left.get(line) ?? 0;
    if (count) {
      left.set(line, count - 1);
    } else {
      missing += 1;
    }
  }
  return missing;
}

/**
 * What a change is beyond another: the files whose changed lines differ between `oldBase..oldHead` and `newBase..newHead`,
 * the lines the new change adds that the old lacks (`added`) and the old change's lines it dropped (`deleted`). Each change is
 * read over its own base, so what the base gained between them is not counted. Zeros when git can't say.
 */
export function changeDelta(
  repo: string,
  old: { base: string; head: string },
  now: { base: string; head: string },
): { files: number; added: number; deleted: number } {
  const delta = { files: 0, added: 0, deleted: 0 };
  try {
    const before = changedLines(repo, old.base, old.head);
    const after = changedLines(repo, now.base, now.head);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(key) ?? [];
      const later = after.get(key) ?? [];
      const added = missingFrom(later, was);
      const deleted = missingFrom(was, later);
      if (added || deleted) {
        delta.files += 1;
        delta.added += added;
        delta.deleted += deleted;
      }
    }
  } catch {
    return { files: 0, added: 0, deleted: 0 };
  }
  return delta;
}

/** Whether main (`upstream`) has every commit of `head` as a cherry-pick or the commit itself (`git cherry` shows no `+` line); false when git can't say. */
export function isCherryPicked(repo: string, upstream: string, head: string): boolean {
  try {
    const lines = runGit(repo, ['cherry', '--end-of-options', upstream, head]).split('\n');
    return !lines.some((line) => line.startsWith('+'));
  } catch {
    return false;
  }
}

/** isAncestor without blocking the bridge, with runGitAsync's 20 s limit unless told another. */
export async function isAncestorAsync(
  repo: string,
  ancestor: string,
  descendant: string,
  timeout?: number,
): Promise<boolean> {
  const checked = await runGitAsync(
    repo,
    ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant],
    { timeout },
  );
  return checked.code === 0;
}

/**
 * The patch-id (`git patch-id --stable`) of what a tip changes against the first of `bases` it shares history with: the diff
 * from their merge-base to the tip. Equal for a tip and a copy of it rebased onto a moved base, whatever the shas. Null when
 * no base resolves, the diff is empty (landed in its base) or git fails.
 */
export async function branchPatchIdAsync(
  repo: string,
  tip: string,
  bases: string[],
  timeout?: number,
): Promise<string | null> {
  for (const base of bases) {
    const found = await runGitAsync(repo, ['merge-base', '--end-of-options', base, tip], {
      timeout,
    });
    const fork = found.stdout.trim();
    if (found.code !== 0 || !fork) {
      continue;
    }
    const diff = await runGitAsync(
      repo,
      ['diff', '--no-color', '--no-ext-diff', '--end-of-options', fork, tip],
      { timeout },
    );
    if (diff.code !== 0 || !diff.stdout.trim()) {
      return null;
    }
    return new Promise((resolve) => {
      const child = execFile(
        'git',
        ['-C', repo, 'patch-id', '--stable'],
        { timeout, maxBuffer: 1024 * 1024 },
        (err, stdout) => resolve(err ? null : stdout.trim().split(/\s+/)[0] || null),
      );
      child.stdin?.end(diff.stdout);
    });
  }
  return null;
}

/**
 * Whether a branch has moved past `told`: its tip `tip` is a commit on top of it, or the branch's own change (against
 * `bases`, the default branch's refs, the local one first so a lagging origin one cannot widen the diff) is not the one `told` made, as after an amend. The same change on a moved base (a
 * pure rebase) has not moved, and neither has the same tip. This is the meaning of `localFreshness`'s "new commit, an amend, a
 * rebase that changed a patch" without its diff compare. Null when git cannot say.
 */
export async function branchMovedPastAsync(
  repo: string,
  told: string,
  tip: string,
  bases: string[],
): Promise<boolean | null> {
  if (told === tip) {
    return false;
  }
  if (await isAncestorAsync(repo, told, tip)) {
    return true;
  }
  const [was, now] = await Promise.all([
    branchPatchIdAsync(repo, told, bases),
    branchPatchIdAsync(repo, tip, bases),
  ]);
  return was && now ? was !== now : null;
}

/**
 * origin's copy of a branch, asked of origin itself (no fetch): its sha, or null when origin has no such branch. `ok` is
 * false, with git's first line of complaint, when origin can't be reached.
 */
export async function remoteBranchSha(
  repo: string,
  branch: string,
  timeout?: number,
): Promise<{ ok: true; sha: string | null } | { ok: false; error: string }> {
  const listed = await runGitAsync(
    repo,
    ['ls-remote', '--heads', '--end-of-options', 'origin', `refs/heads/${branch}`],
    {
      timeout,
    },
  );
  if (listed.code !== 0) {
    return { ok: false, error: listed.stderr.trim().split('\n')[0] || 'git ls-remote failed' };
  }
  return { ok: true, sha: listed.stdout.trim().split(/\s+/)[0] || null };
}

/** The branch names origin has, asked of origin itself (no fetch): `ok` is false, with git's first line of complaint, when origin can't be reached. */
export async function remoteBranchNames(
  repo: string,
  timeout?: number,
): Promise<{ ok: true; names: Set<string> } | { ok: false; error: string }> {
  const listed = await runGitAsync(repo, ['ls-remote', '--heads', '--end-of-options', 'origin'], {
    timeout,
  });
  if (listed.code !== 0) {
    return { ok: false, error: listed.stderr.trim().split('\n')[0] || 'git ls-remote failed' };
  }
  const names = listed.stdout.split('\n').flatMap((line) => line.split('\trefs/heads/')[1] ?? []);
  return { ok: true, names: new Set(names) };
}
