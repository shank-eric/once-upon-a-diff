import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { isAncestorAsync, runGitAsync } from '@once-upon-a-diff/adapters/git';
import { parseWorktrees } from '@once-upon-a-diff/state/queues/backlog/links';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/links';
import type { BoardOptions } from './options.ts';
import type { SpawnGate } from './spawn-gate.ts';

export async function lookBranch(
  gate: SpawnGate,
  cwd: string,
  kept: { branch: string | null } | undefined,
): Promise<string | null> {
  // symbolic-ref also answers on a branch with no commits yet, and fails when HEAD is detached
  const out = await gate.run(() =>
    runGitAsync(cwd, ['symbolic-ref', '--short', 'HEAD'], { timeout: 3000 }),
  );
  // a lookup that timed out under load keeps the last good branch; any other failure (detached, not a repo) is no branch
  let branch: string | null = null;
  if (out.code === 0 && out.stdout.trim()) {
    branch = out.stdout.trim();
  } else if (out.killed) {
    branch = kept?.branch ?? null;
  }
  return branch;
}

export async function lookWorktrees(
  gate: SpawnGate,
  options: BoardOptions,
  cwd: string,
  kept: Worktree[] | undefined,
): Promise<Worktree[]> {
  const out = await gate.run(() =>
    (options.worktreeListRun || runGitAsync)(cwd, ['worktree', 'list', '--porcelain'], {
      timeout: options.worktreeListMs ?? 3000,
    }),
  );
  // a list that timed out under load keeps the last good one, so a card does not lose its worktree for a few seconds;
  // any other failure (git's 128 for a deleted folder or a non-repo) is no list
  let list: Worktree[] = [];
  if (out.code === 0) {
    list = parseWorktrees(out.stdout);
  } else if (out.killed) {
    list = kept ?? [];
  }
  return list;
}

/** Whether the branch's tip is in one of the main checkout's branches (main or master, local or origin's). */
async function isInMainLine(gate: SpawnGate, main: Worktree, branch: string): Promise<boolean> {
  const lines = defaultBranchCandidates(main.branch)
    .filter((name) => name !== branch)
    .flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  for (const line of [...new Set(lines)]) {
    const inLine = await gate.run(() =>
      isAncestorAsync(main.path, `refs/heads/${branch}`, line, 3000),
    );
    if (inLine) {
      return true;
    }
  }
  return false;
}

/** When it landed: the branch tip's commit time (a fast-forward keeps its commits' own times). */
async function landedAt(gate: SpawnGate, main: Worktree, branch: string): Promise<number | null> {
  const tip = await gate.run(() =>
    runGitAsync(main.path, ['log', '-1', '--format=%ct', `refs/heads/${branch}`], {
      timeout: 3000,
    }),
  );
  const seconds = tip.code === 0 ? Number(tip.stdout.trim()) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export async function lookMerged(
  gate: SpawnGate,
  main: Worktree,
  branch: string,
): Promise<{ merged: boolean; mergedAt: number | null }> {
  const log = await gate.run(() =>
    runGitAsync(main.path, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`], {
      timeout: 3000,
    }),
  );
  const shas = log.code === 0 ? log.stdout.split('\n').filter(Boolean) : [];
  // a reflog that never moved is a branch with no commits of its own: an ancestor of main, but not merged
  if (shas.length <= 1 || shas[0] === shas[shas.length - 1]) {
    return { merged: false, mergedAt: null };
  }
  if (!(await isInMainLine(gate, main, branch))) {
    return { merged: false, mergedAt: null };
  }
  return { merged: true, mergedAt: await landedAt(gate, main, branch) };
}
