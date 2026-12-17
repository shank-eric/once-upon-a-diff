/** Every git failure, a slow one included (this runs in the board's Finish request), means made nothing; with no start tip the author passes `--commit`. */
import { remoteNamed } from '@once-upon-a-diff/foundation/repos';
import { defaultBranchOf, runGit } from '@once-upon-a-diff/adapters/git';
import type { AgentResult } from './agent-types.ts';
import type { LedgerAgent } from './ledger.ts';

const GIT_TIMEOUT_MS = 3000;

type Registered = Pick<LedgerAgent, 'cwd' | 'branch' | 'repo' | 'tip'>;

/** The commit a local branch points at in a checkout of the agent's repo, or null (no such branch, folder or repo). */
export function branchTip(
  cwd: string | null | undefined,
  branch: string | null | undefined,
  repo?: string | null,
): string | null {
  if (!cwd || !branch) {
    return null;
  }
  try {
    if (repo) {
      // any host: a GitHub Enterprise or GitLab checkout registered with --repo counts too (this never reaches gh)
      if (
        !remoteNamed(
          runGit(cwd, ['remote', 'get-url', 'origin'], {
            quiet: true,
            timeoutMs: GIT_TIMEOUT_MS,
          }).trim(),
          repo,
        )
      ) {
        return null;
      }
    }
    return (
      runGit(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], {
        quiet: true,
        timeoutMs: GIT_TIMEOUT_MS,
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/** The result for a run whose registered branch moved since it started, or null. */
export function madeOnBranch(agent: Registered): AgentResult | null {
  if (!agent.tip || !agent.branch) {
    return null;
  }
  const tip = branchTip(agent.cwd, agent.branch, agent.repo);
  return tip && tip !== agent.tip ? { commit: tip, branch: agent.branch } : null;
}

/** Unlike madeOnBranch, a branch fast-forwarded into main does not count: a hand-back holds what the run built, not what a deploy landed. */
export function madeAboveBase(agent: Registered): AgentResult | null {
  if (!agent.cwd || !agent.branch) {
    return null;
  }
  const tip = branchTip(agent.cwd, agent.branch);
  const base = branchTip(agent.cwd, defaultBranchOf(agent.cwd) ?? 'main');
  return tip && tip !== agent.tip && tip !== base ? { commit: tip, branch: agent.branch } : null;
}

/** Null when there is no such worktree or git fails or is slow: nothing to say, never an error. */
export function uncommittedWorktree(agent: Pick<LedgerAgent, 'cwd' | 'branch'>): string | null {
  if (!agent.cwd || !agent.branch) {
    return null;
  }
  try {
    const listed = runGit(agent.cwd, ['worktree', 'list', '--porcelain'], {
      quiet: true,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    for (const block of listed.split(/\n\s*\n/)) {
      const lines = block.split('\n').map((line) => line.trimEnd());
      const dir = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
      if (dir && lines.includes(`branch refs/heads/${agent.branch}`)) {
        const status = runGit(
          dir,
          ['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain'],
          { quiet: true, timeoutMs: GIT_TIMEOUT_MS },
        );
        return status.trim() ? dir : null;
      }
    }
  } catch {
    /* no worktree to look at */
  }
  return null;
}
