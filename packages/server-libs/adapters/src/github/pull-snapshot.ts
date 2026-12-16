/** A PR's GraphQL page read into a snapshot. */
import type { MergeState, Person, PullSnapshot, Remark, Verdict } from '../host-types.ts';

interface RawWho {
  login: string;
  __typename?: string;
}
interface RawStamped {
  createdAt?: string;
  body?: string;
  submittedAt?: string;
  author: RawWho | null;
}
export interface RawPull {
  number?: number;
  url?: string;
  title?: string;
  author?: RawWho | null;
  merged: boolean;
  mergedAt?: string | null;
  closedAt?: string | null;
  state: string;
  isDraft?: boolean;
  headRefName?: string | null;
  headRef: { id: string } | null;
  mergeStateStatus?: string;
  baseRefName?: string | null;
  reviewDecision?: string | null;
  baseRef?: {
    branchProtectionRule: { requiredApprovingReviewCount: number | null } | null;
    refUpdateRule: { requiredApprovingReviewCount: number | null } | null;
  } | null;
  reviewRequests?: { nodes: { requestedReviewer: { login?: string } | null }[] };
  latestOpinionatedReviews?: { nodes: { state: string; author: RawWho | null }[] };
  reviews: { nodes: (RawStamped & { state?: string })[] };
  reviewThreads?: {
    nodes: {
      isResolved: boolean;
      opener?: { nodes: RawStamped[] };
      comments: { nodes: RawStamped[] };
    }[];
  };
  comments?: { nodes: RawStamped[] };
  commits?: {
    nodes: {
      commit: {
        committedDate: string;
        author: { user: { login: string } | null } | null;
        statusCheckRollup: { state: string } | null;
      };
    }[];
  };
  files: {
    totalCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: { viewerViewedState: string }[];
  };
}

const personOf = (who: RawWho | null | undefined): Person | null =>
  who ? { login: who.login, bot: who.__typename === 'Bot' } : null;

const remarkOf = (item: RawStamped): Remark => {
  const when = item.submittedAt || item.createdAt;
  return {
    ...(when ? { at: when } : {}),
    ...(item.body === undefined ? {} : { body: item.body }),
    author: personOf(item.author),
  };
};

const VERDICT: Record<string, Verdict> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
};
const verdictOf = (state: string | undefined): Verdict => VERDICT[state as string] || 'other';

const MERGE_STATE: Record<string, MergeState> = {
  CLEAN: 'clean',
  HAS_HOOKS: 'has_hooks',
  UNSTABLE: 'unstable',
  DRAFT: 'draft',
  DIRTY: 'dirty',
  BEHIND: 'behind',
  BLOCKED: 'blocked',
};

function checksOf(rollup: string | undefined): NonNullable<PullSnapshot['lastCommit']>['checks'] {
  if (rollup === 'SUCCESS') {
    return 'success';
  }
  if (rollup === 'FAILURE' || rollup === 'ERROR') {
    return 'failure';
  }
  return rollup === 'PENDING' || rollup === 'EXPECTED' ? 'pending' : null;
}

/** Only an approval or a still-required review is kept: CHANGES_REQUESTED is read from the reviews themselves. */
function decisionOf(decision: string | null | undefined): PullSnapshot['decision'] {
  if (decision === 'APPROVED') {
    return 'approved';
  }
  return decision === 'REVIEW_REQUIRED' ? 'review_required' : null;
}

function stateOf(raw: RawPull): PullSnapshot['state'] {
  if (raw.merged) {
    return 'merged';
  }
  return raw.state === 'CLOSED' ? 'closed' : 'open';
}

function requiredOf(raw: RawPull): number | null {
  const counts = [
    raw.baseRef?.branchProtectionRule?.requiredApprovingReviewCount,
    raw.baseRef?.refUpdateRule?.requiredApprovingReviewCount,
  ].filter((count): count is number => typeof count === 'number');
  return counts.length ? Math.max(...counts) : null;
}

function lastCommitOf(raw: RawPull): Pick<PullSnapshot, 'lastCommit'> {
  const commit = raw.commits?.nodes[0]?.commit;
  if (!commit) {
    return {};
  }
  return {
    lastCommit: {
      at: commit.committedDate,
      authorLogin: commit.author?.user?.login ?? null,
      checks: checksOf(commit.statusCheckRollup?.state),
    },
  };
}

function reviewsOf(raw: RawPull): PullSnapshot['reviews'] {
  return raw.reviews.nodes.map((review) => ({
    verdict: verdictOf(review.state),
    ...(review.body === undefined ? {} : { body: review.body }),
    ...(review.submittedAt ? { at: review.submittedAt } : {}),
    author: personOf(review.author),
  }));
}

function threadsOf(raw: RawPull): PullSnapshot['threads'] {
  return (raw.reviewThreads?.nodes || []).map((thread) => ({
    resolved: thread.isResolved,
    ...(thread.opener?.nodes[0] ? { opener: remarkOf(thread.opener.nodes[0]) } : {}),
    comments: thread.comments.nodes.map(remarkOf),
  }));
}

function reviewersOf(raw: RawPull): Pick<PullSnapshot, 'requestedReviewers' | 'standingReviews'> {
  return {
    requestedReviewers: (raw.reviewRequests?.nodes || []).flatMap((request) =>
      request.requestedReviewer?.login ? [request.requestedReviewer.login] : [],
    ),
    standingReviews: (raw.latestOpinionatedReviews?.nodes || []).map((review) => ({
      verdict: verdictOf(review.state),
      author: personOf(review.author),
    })),
  };
}

function refsOf(
  raw: RawPull,
): Pick<PullSnapshot, 'headBranch' | 'headBranchExists' | 'baseBranch' | 'mergedAt' | 'closedAt'> {
  return {
    headBranch: raw.headRefName ?? null,
    headBranchExists: !!raw.headRef,
    baseBranch: raw.baseRefName ?? null,
    mergedAt: raw.mergedAt ?? null,
    closedAt: raw.closedAt ?? null,
  };
}

export function pullOf(raw: RawPull): PullSnapshot {
  return {
    number: raw.number ?? null,
    url: raw.url ?? null,
    title: raw.title ?? null,
    author: personOf(raw.author),
    state: stateOf(raw),
    draft: raw.isDraft === true,
    ...refsOf(raw),
    mergeState: MERGE_STATE[raw.mergeStateStatus as string] || 'unknown',
    decision: decisionOf(raw.reviewDecision),
    requiredByProtection: requiredOf(raw),
    ...reviewersOf(raw),
    reviews: reviewsOf(raw),
    threads: threadsOf(raw),
    comments: (raw.comments?.nodes || []).map(remarkOf),
    ...lastCommitOf(raw),
  };
}
