/** A PR's facts: its head, its page of GraphQL, the rules on its base branch. */
import type { CodeHost, PullPage } from '../host-types.ts';
import { pullOf, type RawPull } from './pull-snapshot.ts';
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
