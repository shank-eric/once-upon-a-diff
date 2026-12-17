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

/** A pure rebase has not moved. */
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
