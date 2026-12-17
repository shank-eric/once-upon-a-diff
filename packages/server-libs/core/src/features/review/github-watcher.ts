// A merged PR, or one closed with its head branch gone, drops out of the inbox.
// Otherwise a story is auto-marked on a review submitted after its build or on every file Viewed, unless it has a mark or approval.
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { branchKey, prKey, repoKey } from '@once-upon-a-diff/terms/ids';
import type { PrInfo, ReviewedBy } from '@once-upon-a-diff/contracts/types';
import type { BranchPr, RequestedPr } from './github-checks.ts';
import { LocalStories } from './github-watcher/local-stories.ts';

/** The least time between two refreshes of the same branch or PR (a burst of pings is one). */
export const REFRESH_GAP_MS = GITHUB_WINDOWS.refreshGap;
/** Under the 6.5 s between the extension's two pings, so the second still asks again once GitHub's search has caught up. */
export const LIST_GAP_MS = GITHUB_WINDOWS.listGap;

/** What the watcher knows right now, as plain data (keys are `prKey` and `branchKey`): the board's build reads this copy and never the watcher itself. */
export interface ReviewSnapshot {
  infos: Map<string, { at: number; info: PrInfo }>;
  branches: Map<string, { answeredAt: number | null; pr: BranchPr | null | undefined }>;
  requested: RequestedPr[];
}

export class AutoReview extends LocalStories {
  /** A copy of what GitHub last said (PR details, branch PRs, the requested list), for a build to read without the watcher. */
  snapshot(): ReviewSnapshot {
    const infos = new Map(
      [...this.known].map(([key, one]) => [key, { at: one.at, info: one.info }]),
    );
    const branches = new Map(
      [...this.branches].map(([key, one]) => [
        key,
        { answeredAt: one.answeredAt ?? null, pr: one.pr },
      ]),
    );
    return { infos, branches, requested: [...this.requested()] };
  }

  /** What GitHub last said about a PR, or null when it hasn't answered yet (or the check carries no detail). */
  info(repo: string, number: number): PrInfo | null {
    return this.known.get(prKey(repo, number))?.info || null;
  }

  /** When GitHub last answered about a PR (this run, or the file's): null when it never has. */
  infoAt(repo: string, number: number): number | null {
    return this.known.get(prKey(repo, number))?.at ?? null;
  }

  /** When GitHub last answered about a branch's PR (this run, or the file's): null when it never has. */
  branchAt(repo: string, branch: string): number | null {
    return this.branches.get(branchKey(repo, branch))?.answeredAt ?? null;
  }

  /** The open PRs GitHub last said wait on your review or are yours ([] until it first answers). */
  requested(): RequestedPr[] {
    return this.asked?.list || [];
  }

  /** Asks about a PR that has no story in the inbox (the board's), for its details only. Shares the check a story's PR already has. */
  kickInfo(repo: string, number: number, now: number): void {
    this.ask(repo, number, now);
  }

  /** Marks this branch's PR answers and the PR lists stale; false for a repo the board doesn't follow or after a recent refresh. */
  refresh(
    input: { repo: string; branch?: string | null; number?: number | null },
    now = Date.now(),
  ): boolean {
    const { repo, number } = input;
    const branch = input.branch || null;
    if (!this.followsRepo(repo)) {
      return false;
    }
    this.dropElapsedGaps(now);
    const gapKey = `${repoKey(repo)}@${branch ?? ''}#${number ?? ''}`;
    if (this.refreshedAt.has(gapKey)) {
      return false;
    }
    this.refreshedAt.set(gapKey, now);
    for (const one of this.markStaleFor(repo, branch, number)) {
      this.checked.delete(prKey(repo, one));
      this.failures.delete(prKey(repo, one));
    }
    this.markListsStale(now);
    return true;
  }

  private dropElapsedGaps(now: number): void {
    for (const [key, when] of this.refreshedAt) {
      if (now - when >= REFRESH_GAP_MS) {
        this.refreshedAt.delete(key);
      }
    }
  }

  private markStaleFor(
    repo: string,
    branch: string | null,
    number: number | null | undefined,
  ): Set<number> {
    const named = branch ?? (number ? this.branchOfKnownPr(repo, number) : null);
    const numbers = new Set<number>([
      ...(number ? [number] : []),
      ...(named ? this.markBranchStaleFor(repo, named) : []),
    ]);
    if (number) {
      this.markBranchesOfPrStale(repo, number);
    }
    return numbers;
  }

  private markListsStale(now: number): void {
    if (this.asked && now - this.listRefreshedAt >= LIST_GAP_MS) {
      this.listRefreshedAt = now;
      this.asked = { ...this.asked, at: 0 };
      // an ask already out started before what you did: its answer must not replace the stale mark
      this.askedSeq++;
    }
  }

  /** Resolves when every check started so far has finished (for tests). */
  async idle(): Promise<void> {
    while (this.running.size) {
      await Promise.all([...this.running]);
    }
  }
}

export type { ReviewedBy };
