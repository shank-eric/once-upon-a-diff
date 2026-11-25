/** A PR's facts: its head, its page of GraphQL, the rules on its base branch. */
import type {
  CodeHost,
  MergeState,
  Person,
  PullPage,
  PullSnapshot,
  Remark,
  Verdict,
} from '../host-types.ts';
import { failure, type GraphqlErrors, type Gh } from './run.ts';

const PULL_QUERY = `query($owner:String!,$name:String!,$pr:Int!,$after:String){
  viewer{login}
  repository(owner:$owner,name:$name){pullRequest(number:$pr){
    number url title author{login} merged mergedAt closedAt state isDraft headRefName headRef{id} mergeStateStatus reviewDecision baseRefName
    baseRef{branchProtectionRule{requiredApprovingReviewCount} refUpdateRule{requiredApprovingReviewCount}}
    reviewRequests(first:30){nodes{requestedReviewer{... on User{login}}}}
    latestOpinionatedReviews(first:50){nodes{state author{login}}}
    reviews(last:100,states:[APPROVED,CHANGES_REQUESTED,COMMENTED]){nodes{state body submittedAt author{login __typename}}}
    reviewThreads(last:50){nodes{isResolved opener:comments(first:1){nodes{createdAt body author{login __typename}}} comments(last:30){nodes{createdAt body author{login __typename}}}}}
    comments(last:30){nodes{createdAt author{login __typename}}}
    commits(last:1){nodes{commit{committedDate author{user{login}} statusCheckRollup{state}}}}
    files(first:100,after:$after){totalCount pageInfo{hasNextPage endCursor} nodes{viewerViewedState}}}}}`;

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
interface RawPull {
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

function pullOf(raw: RawPull): PullSnapshot {
  const counts = [
    raw.baseRef?.branchProtectionRule?.requiredApprovingReviewCount,
    raw.baseRef?.refUpdateRule?.requiredApprovingReviewCount,
  ].filter((count): count is number => typeof count === 'number');
  const commit = raw.commits?.nodes[0]?.commit;
  return {
    number: raw.number ?? null,
    url: raw.url ?? null,
    title: raw.title ?? null,
    author: personOf(raw.author),
    state: stateOf(raw),
    draft: raw.isDraft === true,
    headBranch: raw.headRefName ?? null,
    headBranchExists: !!raw.headRef,
    baseBranch: raw.baseRefName ?? null,
    mergedAt: raw.mergedAt ?? null,
    closedAt: raw.closedAt ?? null,
    mergeState: MERGE_STATE[raw.mergeStateStatus as string] || 'unknown',
    decision: decisionOf(raw.reviewDecision),
    requiredByProtection: counts.length ? Math.max(...counts) : null,
    requestedReviewers: (raw.reviewRequests?.nodes || []).flatMap((request) =>
      request.requestedReviewer?.login ? [request.requestedReviewer.login] : [],
    ),
    standingReviews: (raw.latestOpinionatedReviews?.nodes || []).map((review) => ({
      verdict: verdictOf(review.state),
      author: personOf(review.author),
    })),
    reviews: raw.reviews.nodes.map((review) => ({
      verdict: verdictOf(review.state),
      ...(review.body === undefined ? {} : { body: review.body }),
      ...(review.submittedAt ? { at: review.submittedAt } : {}),
      author: personOf(review.author),
    })),
    threads: (raw.reviewThreads?.nodes || []).map((thread) => ({
      resolved: thread.isResolved,
      ...(thread.opener?.nodes[0] ? { opener: remarkOf(thread.opener.nodes[0]) } : {}),
      comments: thread.comments.nodes.map(remarkOf),
    })),
    comments: (raw.comments?.nodes || []).map(remarkOf),
    ...(commit
      ? {
          lastCommit: {
            at: commit.committedDate,
            authorLogin: commit.author?.user?.login ?? null,
            checks: checksOf(commit.statusCheckRollup?.state),
          },
        }
      : {}),
  };
}

export const pullCalls = ({
  api,
  graphql,
}: Gh): Pick<CodeHost, 'prHeadSha' | 'prHeadBranch' | 'requiredApprovals' | 'pullPage'> => ({
  async prHeadSha(repo, number) {
    return (await api<{ head: { sha: string } }>(`repos/${repo}/pulls/${number}`)).head.sha;
  },

  /** One call with a short timeout: an agent start must not hang. */
  async prHeadBranch(repo, number) {
    const body = await api<{ head?: { ref?: unknown } } | null>(`repos/${repo}/pulls/${number}`, {
      timeout: 15000,
    });
    const ref = body?.head?.ref;
    return typeof ref === 'string' && ref ? ref : null;
  },

  /** The rulesets' rules for the base branch (up to 100, which is as many as a page holds). */
  async requiredApprovals(repo, base) {
    const rules = await api<{ type?: string; parameters?: Record<string, unknown> }[]>(
      `repos/${repo}/rules/branches/${encodeURIComponent(base)}?per_page=100`,
      { timeout: 20000 },
    );
    const counts = (Array.isArray(rules) ? rules : [])
      .filter((rule) => rule?.type === 'pull_request')
      .map((rule) => Number(rule.parameters?.required_approving_review_count))
      .filter((count) => Number.isFinite(count));
    return counts.length ? Math.max(...counts) : null;
  },

  async pullPage(repo, number, after) {
    const [owner, name] = repo.split('/');
    const out = await graphql<
      GraphqlErrors & {
        data?: {
          viewer: { login: string };
          repository: { pullRequest: RawPull | null } | null;
        };
      }
    >(
      PULL_QUERY,
      { owner, name, pr: number, ...(after ? { after } : {}) },
      { timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
    );
    const raw = out.data?.repository?.pullRequest;
    if (out.errors?.length || !out.data || !raw) {
      throw failure(out, 'no such PR');
    }
    const { totalCount, pageInfo, nodes } = raw.files;
    return {
      viewer: out.data.viewer.login,
      pull: pullOf(raw),
      files: {
        total: totalCount,
        viewed: nodes.filter((file) => file.viewerViewedState === 'VIEWED').length,
        next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      },
    } satisfies PullPage;
  },
});
