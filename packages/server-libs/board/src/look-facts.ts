import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { landingKey, movedAnswer } from './looks-rules.ts';
import type { GitMiss, GitSnapshot, LooksSnapshot } from './looks-types.ts';
import { BRANCH_CACHE_MS } from './constants.ts';
import type { AheadLooks } from './ahead-looks.ts';
import type { MoveLooks } from './move-looks.ts';
import type { Scan } from './worktrees/worktrees.ts';
import type { Kick } from './apply-kicks.ts';

/** The kept git answers a build reads without waiting (tips, ahead counts, moved-past pairs), from the copy; each call is written down so the Board starts the look the live call would have. */
export class LookFacts {
  private data: LooksSnapshot;

  private kicks: Kick[];

  constructor(data: LooksSnapshot, kicks: Kick[]) {
    this.data = data;
    this.kicks = kicks;
  }

  tipOf = (repo: string, ref: string): string | null => {
    const key = `${repo}\0${ref}`;
    if (!this.data.fresh.tips.has(key)) {
      this.kicks.push({ on: 'looks', call: 'tipOf', args: [repo, ref] });
    }
    return this.data.tips.get(key) ?? null;
  };

  aheadFor: AheadLooks['aheadFor'] = (found, branch) => {
    const key = `${found.checkout}\0${branch}`;
    if (!this.data.fresh.aheads.has(key)) {
      this.kicks.push({ on: 'looks', call: 'aheadFor', args: [found, branch] });
    }
    const count = this.data.aheads.get(key) ?? found.count;
    if (!count) {
      return null;
    }
    return this.data.diverged.has(key)
      ? { count, story: found.story, diverged: true }
      : { count, story: found.story };
  };

  movedPast: MoveLooks['movedPast'] = (checkout, told, tip, defaultBranch) => {
    const key = `${told}\0${tip}`;
    const own = this.data.moves.get(key);
    // a fresh pair's live look starts nothing, but it still keeps the branch's last answer: a changed answer is kicked for that
    const changesLast = own != null && own !== this.data.lastMoved.get(told);
    if (changesLast || !this.data.fresh.moves.has(key)) {
      this.kicks.push({
        on: 'looks',
        call: 'movedPast',
        args: [checkout, told, tip, defaultBranch],
      });
    }
    // as the live look does, an answer of this pair is the branch's last answer from then on in this build
    if (own !== undefined && own !== null) {
      this.data.lastMoved.set(told, own);
    }
    return movedAnswer(own, this.data.lastMoved.get(told));
  };
}

/**
 * The kept git answers as a build reads them (branch, repo, worktrees, landing), from the copy, never waiting. A fresh answer is
 * used; a stale one is used and its refresh is kicked; no answer at all is a `miss`: the build goes on with none, and the Board
 * asks git (`KeptLooks.fill`) and builds again, so the answer is there and the build never waited.
 */
export class GitFacts {
  private data: GitSnapshot;

  private kicks: Kick[];

  readonly misses: GitMiss[] = [];

  /** the branches a landing was asked of before their worktrees were known: `KeptLooks.fill` answers them once it has the worktrees */
  readonly wanted = new Set<string>();

  constructor(data: GitSnapshot, kicks: Kick[]) {
    this.data = data;
    this.kicks = kicks;
  }

  async branchOf(cwd: string, now: number): Promise<string | null> {
    const kept = this.data.branches.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'branchOf', args: [cwd, now] });
      return null;
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'branchOf', args: [cwd, now] });
    }
    return kept.branch;
  }

  async repoOf(cwd: string): Promise<string | null> {
    const kept = this.data.repos.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'repoOf', args: [cwd] });
      return null;
    }
    // the live call looks again each time (the lookup keeps its own answer for REPO_LOOK_MS), so a stale one is looked at again after the build
    if (!kept.fresh) {
      this.kicks.push({ on: 'looks', call: 'repoOf', args: [cwd] });
    }
    return kept.repo;
  }

  repoAnswered(cwd: string): boolean {
    return this.data.repos.get(cwd)?.answered ?? false;
  }

  async worktreesOf(cwd: string, now: number): Promise<Worktree[]> {
    const kept = this.data.trees.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'worktreesOf', args: [cwd, now] });
      return [];
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'worktreesOf', args: [cwd, now] });
    }
    return kept.list;
  }

  async mergedLocally(
    trees: Worktree[],
    branch: string,
    now: number,
  ): Promise<{ at: number | null } | null> {
    const key = landingKey(trees, branch);
    if (!key) {
      this.wanted.add(branch);
      return null;
    }
    const kept = this.data.landed.get(key);
    if (!kept) {
      this.misses.push({ call: 'mergedLocally', args: [trees, branch, now] });
      return null;
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'mergedLocally', args: [trees, branch, now] });
    }
    return kept.merged ? { at: kept.mergedAt } : null;
  }
}

/** The worktree scanner as a build sees it: what it had when the build started, and a kick written down instead of started. */
export class ScanFacts {
  private scan: Scan;

  private kicks: Kick[];

  constructor(scan: Scan, kicks: Kick[]) {
    this.scan = scan;
    this.kicks = kicks;
  }

  read(): Scan {
    return this.scan;
  }

  kick(seeds: string[] = []): void {
    this.kicks.push({ on: 'scanner', call: 'kick', args: [seeds] });
  }
}
