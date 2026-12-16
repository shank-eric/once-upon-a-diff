import { BRANCH_CACHE_MS } from './constants.ts';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { landingKey } from './looks-rules.ts';
import type { SpawnGate } from './spawn-gate.ts';
import type { LooksHost } from './looks-types.ts';
import { lookBranch, lookMerged, lookWorktrees } from './git-looks.ts';

export class KeptGit {
  readonly branches = new Map<string, { at: number; branch: string | null }>();

  /** whether a branch's commits are in its repo's main checkout (mergedLocally), kept a few seconds */
  readonly landed = new Map<string, { at: number; merged: boolean; mergedAt: number | null }>();

  /** a checkout's worktrees (git worktree list), kept a few seconds */
  readonly trees = new Map<string, { at: number; list: Worktree[] }>();

  /** the background looks on kept answers gone stale (refreshKept), by what they look at */
  readonly refreshing = new Set<string>();

  private deps: { gate: SpawnGate; host: LooksHost; track(look: Promise<unknown>): void };

  constructor(deps: { gate: SpawnGate; host: LooksHost; track(look: Promise<unknown>): void }) {
    this.deps = deps;
  }

  /** A checkout's current branch (null when detached or not a repo), kept a few seconds. */
  async branchOf(cwd: string, now: number): Promise<string | null> {
    const kept = this.branches.get(cwd);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.branch;
    }
    if (kept) {
      // stale: answer with it and look again in the background, so one build in a few never waits on git
      this.refreshKept(`branch\0${cwd}`, async () => {
        const branch = await lookBranch(this.deps.gate, cwd, kept);
        this.branches.set(cwd, { at: now, branch });
        return branch !== kept.branch;
      });
      return kept.branch;
    }
    const branch = await lookBranch(this.deps.gate, cwd, kept);
    this.branches.set(cwd, { at: now, branch });
    return branch;
  }

  /**
   * Runs `look` in the background for a kept answer gone stale, one per key at a time, and drops the kept snapshot when
   * it says the answer changed (true).
   */
  private refreshKept(key: string, look: () => Promise<boolean>, hard = false): void {
    if (this.refreshing.has(key)) {
      return;
    }
    this.refreshing.add(key);
    this.deps.track(
      look()
        .then((changed) => {
          if (changed) {
            // `hard`: what the look found changes a card's place (a PR arrived), so the next poll waits for a build that shows it
            if (hard) {
              this.deps.host.invalidate();
            } else {
              this.deps.host.invalidateSoft();
            }
          }
        })
        .catch(() => undefined)
        .finally(() => this.refreshing.delete(key)),
    );
  }

  /** The worktrees of a checkout's repo (every checkout of it, this one included), kept a few seconds; none when it isn't a repo; the last good list when the call times out. */
  async worktreesOf(cwd: string, now: number): Promise<Worktree[]> {
    const kept = this.trees.get(cwd);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.list;
    }
    if (kept) {
      this.refreshKept(`trees\0${cwd}`, async () => {
        const list = await lookWorktrees(this.deps.gate, this.deps.host.options, cwd, kept.list);
        this.trees.set(cwd, { at: now, list });
        return JSON.stringify(list) !== JSON.stringify(kept.list);
      });
      return kept.list;
    }
    const list = await lookWorktrees(this.deps.gate, this.deps.host.options, cwd, undefined);
    this.trees.set(cwd, { at: now, list });
    return list;
  }

  /**
   * Whether a branch's work is in the repo's main line with no PR to say so (a fast-forward into the main checkout's
   * branch, as Larmor's work lands): the branch has moved since it was created (its reflog) and its tip is in the main
   * checkout's branch, main or master, local or origin's. A branch with no commits of its own is not merged.
   */
  async mergedLocally(
    trees: Worktree[],
    branch: string,
    now: number,
  ): Promise<{ at: number | null } | null> {
    const key = landingKey(trees, branch);
    if (!key) {
      return null;
    }
    const main = trees[0];
    const kept = this.landed.get(key);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.merged ? { at: kept.mergedAt } : null;
    }
    if (kept) {
      this.refreshKept(
        `landed\0${key}`,
        async () => {
          const looked = await lookMerged(this.deps.gate, main, branch);
          this.landed.set(key, { at: now, ...looked });
          return looked.merged !== kept.merged || looked.mergedAt !== kept.mergedAt;
        },
        true,
      );
      return kept.merged ? { at: kept.mergedAt } : null;
    }
    const looked = await lookMerged(this.deps.gate, main, branch);
    this.landed.set(key, { at: now, ...looked });
    return looked.merged ? { at: looked.mergedAt } : null;
  }
}
