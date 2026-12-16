/**
 * Asks GitHub about each PR story the inbox lists. A PR that has merged is dropped from the inbox (a merged.json in
 * the story's state folder, which prStories skips). So is a PR closed without merging whose head branch is gone
 * (`headRef` is null; for a fork PR that is the fork's branch). Closed with the branch still there stays. Otherwise a story is marked
 * reviewed in the inbox by itself, for one of two reasons the reviewer has already acted on GitHub:
 *
 *   review       the signed-in gh user submitted a review on the PR after the story was built (approved, changes
 *                requested, or commented with a body: a reply in a thread is stored as a COMMENTED review with no body,
 *                so an empty one doesn't count)
 *   all viewed   every file in the PR is marked Viewed on GitHub (what skills/once-upon/bin/viewed.sh reads)
 *
 * It is a read-only query through gh (ghEnv drops GITHUB_TOKEN when config.json says so), asked at most once
 * per PR every CACHE_MS, in the background: the inbox list asks for a check and answers at once, and the mark shows
 * on a later poll. There is one check per PR, and its whole answer is kept for the window: the inbox and the board
 * both read it, and it is applied to every listed story for that PR. The same answer carries what the agent board shows
 * about a PR (PrInfo: approvals, merge state, checks, the latest comments by you and by others), and a second small
 * query finds the PR for a branch. The board asks for both in the background as well and reads whatever is kept. A
 * story whose review record has a mark (marked by hand, or unmarked by hand) or an approval is never auto-marked, so a
 * manual unmark sticks. The reason is kept in review.json's mark as `by`.
 *
 * This file is the scheduler: when to ask and what to do with the answers. The asking is in github-checks.ts (with
 * pr-info.ts and merge-rules.ts for what the board shows) and default-branch.ts.
 */
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { branchKey, prKey, repoKey } from '@once-upon-a-diff/terms/ids';
import type { PrInfo, ReviewedBy } from '@once-upon-a-diff/contracts/types';
import type { BranchPr, RequestedPr } from './github-checks.ts';
import { LocalStories } from './github-watcher/local-stories.ts';

/** The least time between two refreshes of the same branch or PR (a burst of pings is one). */
export const REFRESH_GAP_MS = GITHUB_WINDOWS.refreshGap;
/**
 * The least time between two refreshes of the lists (your open PRs): under the 6.5 s between the extension's two pings, so
 * the second one still asks again once GitHub's search has caught up, and a run of pings for different branches can't make
 * a search each.
 */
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

  /**
   * You did something on GitHub (the extension saw it): what GitHub last said about this branch's PR (given by its number, its
   * branch, or both) and the lists of your PRs is stale, so the board's next build asks again. It asks nothing itself, and
   * does nothing (false) for a repo the board follows nothing in (no PR, branch or listed PR of it was asked about): a ping
   * for one costs no rebuild and no search. False also when the same branch or PR was refreshed a moment ago
   * (REFRESH_GAP_MS). The old answers stay until the new ones land. The lists have their own gap (LIST_GAP_MS), so pings for
   * different branches don't each make a search.
   */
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
