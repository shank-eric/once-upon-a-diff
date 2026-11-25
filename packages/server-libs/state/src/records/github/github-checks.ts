/**
 * The read-only checks through the code host: a PR's facts (ghPrCheck), the open PRs waiting on you or yours
 * (ghRequestedCheck), and the PR a branch has (ghBranchCheck).
 */
import { FULL_SHA_RE } from '@once-upon-a-diff/terms/patterns';
import { github } from '@once-upon-a-diff/foundation/gh';
import { isAncestorAsync } from '@once-upon-a-diff/adapters/git';
import { rulesRequired } from './merge-rules.ts';
import { infoOf, latest } from './pr-info.ts';
import type { PullSnapshot, RequestedPr } from '@once-upon-a-diff/adapters/host-types';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';

/**
 * What GitHub says about a PR: whether it merged, and why it counts as reviewed (null when it doesn't yet). Rejects when
 * GitHub can't be asked. `why` is the answer for a story built before your review; a story is judged on its own build
 * time from `reviewed_at` and `viewed`, when the check says them (a check that doesn't is read through `why`).
 */
export interface PrFacts {
  merged: boolean;
  /** closed without merging, and its head branch (in the fork, for a fork PR) is gone */
  abandoned?: boolean;
  /** when GitHub closed an abandoned PR */
  closed_at?: string | null;
  why: 'review' | 'all viewed' | null;
  /** when you last submitted a review that counts (not a COMMENTED one with an empty body), null when you have not */
  reviewed_at?: string | null;
  /** every file in the PR is marked Viewed */
  viewed?: boolean;
  /** what the board shows; a check that doesn't say leaves it out */
  info?: PrInfo;
}
export type PrCheck = (repo: string, number: number) => Promise<PrFacts>;

export { isGone } from '@once-upon-a-diff/foundation/gh';
export type { RequestedPr };

/** The rules an open PR's base branch must meet, from the rulesets (null when the PR is closed or has no base). */
async function rulesetsFor(pr: PullSnapshot, repo: string): Promise<number | null> {
  const base = pr.state === 'open' ? pr.baseBranch : null;
  return base ? await rulesRequired(repo, base) : null;
}

/** Why a PR reads as reviewed: a submitted review, else every file viewed. */
function whyDone(reviewedAt: string | null, allViewed: boolean): PrFacts['why'] {
  if (reviewedAt) {
    return 'review';
  }
  return allViewed ? 'all viewed' : null;
}

/** The real check, as the signed-in gh user. */
export const ghPrCheck: PrCheck = async (repo, number) => {
  let after: string | null = null;
  let viewed = 0;
  let total = 0;
  let info: PrInfo | undefined;
  let reviewedAt: string | null = null;
  for (let pages = 0; pages < 50; pages++) {
    const page = await github.pullPage(repo, number, after ?? undefined);
    const pr = page.pull;
    const login = page.viewer.toLowerCase();
    if (!info) {
      const fromRulesets = await rulesetsFor(pr, repo);
      info = infoOf(pr, login, repo, number, fromRulesets);
    }
    if (pr.state === 'merged') {
      return { merged: true, why: null, info };
    }
    if (pr.state === 'closed' && !pr.headBranchExists) {
      return { merged: false, abandoned: true, closed_at: pr.closedAt ?? null, why: null, info };
    }
    reviewedAt = reviewedAt ?? latestReviewBy(pr, login);
    total = page.files.total;
    viewed += page.files.viewed;
    if (!page.files.next) {
      break;
    }
    after = page.files.next;
  }
  const allViewed = total > 0 && viewed === total;
  const why = whyDone(reviewedAt, allViewed);
  return { merged: false, why, reviewed_at: reviewedAt ?? null, viewed: allViewed, info };
};

/** When the viewer last submitted a review that counts: any verdict but a comment with no body (what a reply in a thread leaves). */
function latestReviewBy(pr: PullSnapshot, viewer: string): string | null {
  return latest(
    pr.reviews
      .filter(
        (review) =>
          review.author?.login.toLowerCase() === viewer &&
          (review.verdict !== 'commented' || !!review.body?.trim()),
      )
      .map((review) => review.at),
  );
}

/** Why a story counts as reviewed by what the check found, judged on when the story was built. */
export function whyReviewed(facts: PrFacts, builtAt: string): PrFacts['why'] {
  if (facts.reviewed_at === undefined && facts.viewed === undefined) {
    return facts.why;
  }
  const built = Date.parse(builtAt);
  if (facts.reviewed_at && Date.parse(facts.reviewed_at) > built) {
    return 'review';
  }
  return facts.viewed ? 'all viewed' : null;
}

/**
 * The open PRs the board starts from with or without a story, by repo and number: the ones GitHub is waiting on your
 * review for, and the ones you opened (a PR of yours with no story and no session on its branch is still yours to
 * watch). Only review requests made of you by name count (`user-review-requested:@me`, where `review-requested:@me`
 * also takes the teams you are in), the same as PrInfo's `review_requested`, which reads the requested reviewer as a User.
 */
export type RequestedCheck = () => Promise<RequestedPr[]>;

export const ghRequestedCheck: RequestedCheck = () => github.requestedPulls();

/** The PR GitHub has for a branch: an open one, else the latest merged one that the local branch contains. */
export interface BranchPr {
  number: number;
  state: 'open' | 'merged';
  merged_at: string | null;
  /** a merged PR's last commit on the branch: what a squash merge shipped, which no ancestor check can see */
  head_oid?: string;
  /**
   * The asked heads (a story's head, its approved head) that the merged PR contains. GitHub can add a commit after
   * approval (Update branch, an applied suggestion), so a squash merge's last commit is then none of the story's heads
   * while the approved one is still among the PR's commits.
   */
  shipped?: string[];
}
/**
 * `checkout` is the local checkout the branch is in, where a merged PR's head commit is looked for. `heads` are commits
 * the caller's stories are at (the head, the approved head): a merged PR whose last commit is one of them counts without
 * the local branch containing it, which a deleted branch (`gh pr merge --delete-branch`) can't.
 */
export type BranchCheck = (
  repo: string,
  branch: string,
  checkout: string,
  heads?: string[],
) => Promise<BranchPr | null>;

/** Whether a commit is the local branch's tip or behind it (false when the checkout doesn't have the commit). */
async function onBranch(checkout: string, branch: string, oid: string): Promise<boolean> {
  if (!FULL_SHA_RE.test(oid)) {
    return false;
  }
  return isAncestorAsync(checkout, oid, `refs/heads/${branch}`, 10000);
}

/**
 * The real branch check. Only PRs whose head is in this repo count (a fork's branch of the same name
 * is someone else's work). An open one wins. A merged one counts only when its head commit is the local branch's tip
 * or behind it, or one of the caller's heads is among its last commits (GitHub added a commit after the approval), so a
 * branch name reused after a merge doesn't pick up the old PR; the latest merged one is taken.
 */
export const ghBranchCheck: BranchCheck = async (repo, branch, checkout, heads = []) => {
  const { open, merged } = await github.pullsOfBranch(repo, branch);
  if (open[0]) {
    return { number: open[0].number, state: 'open', merged_at: null };
  }
  for (const node of merged) {
    const oids = new Set(node.commitShas);
    const shipped = heads.filter((head) => head === node.headSha || oids.has(head));
    if (shipped.length || (await onBranch(checkout, branch, node.headSha))) {
      return {
        number: node.number,
        state: 'merged',
        merged_at: node.mergedAt,
        head_oid: node.headSha,
        ...(shipped.length ? { shipped } : {}),
      };
    }
  }
  return null;
};
