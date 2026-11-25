/** The open PRs that wait on you or are yours, and the open PRs of a branch. */
import { prKey } from '@once-upon-a-diff/terms/ids';
import type { CodeHost, RequestedPr } from '../host-types.ts';
import { failure, parseJson, type GraphqlErrors, type Gh } from './run.ts';

const SEARCH_FIELDS = 'nodes{... on PullRequest{number createdAt repository{nameWithOwner}}}';
const REQUESTED_QUERY = `query{
  requested:search(query:"is:pr is:open user-review-requested:@me archived:false",type:ISSUE,first:30){${SEARCH_FIELDS}}
  mine:search(query:"is:pr is:open author:@me archived:false",type:ISSUE,first:50){${SEARCH_FIELDS}}}`;

type SearchNode = { number?: number; createdAt?: string; repository?: { nameWithOwner: string } };
type SearchAnswer = { requested?: { nodes: SearchNode[] }; mine?: { nodes: SearchNode[] } };

/** The PRs in both searches' answers, each once, review requests first. */
function requestedOf(data: SearchAnswer): RequestedPr[] {
  const seen = new Set<string>();
  return [...(data.requested?.nodes ?? []), ...(data.mine?.nodes ?? [])].flatMap((node) => {
    if (!node.number || !node.repository) {
      return [];
    }
    const key = prKey(node.repository.nameWithOwner, node.number);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [
      {
        repo: node.repository.nameWithOwner,
        number: node.number,
        ...(node.createdAt ? { created_at: node.createdAt } : {}),
      },
    ];
  });
}

export const openPullsCalls = ({
  graphql,
  run,
}: Gh): Pick<CodeHost, 'requestedPulls' | 'openPulls'> => ({
  async requestedPulls() {
    const out = await graphql<GraphqlErrors & { data?: SearchAnswer }>(
      REQUESTED_QUERY,
      {},
      { timeout: 30000 },
    );
    if (out.errors?.length || !out.data) {
      throw failure(out, 'no answer');
    }
    return requestedOf(out.data);
  },

  /** `gh pr list`: an empty array when none. A PR from a fork with the same branch name is dropped: it is not this branch's PR. */
  async openPulls(repo, branch) {
    const found = parseJson(
      await run([
        ...['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open'],
        ...['--json', 'number,url,createdAt,isCrossRepository', '--limit', '30'],
      ]),
    ) as { number: number; url: string; createdAt?: string; isCrossRepository?: boolean }[];
    return found
      .filter((pull) => !pull.isCrossRepository)
      .map(({ number, url, createdAt }) =>
        createdAt ? { number, url, createdAt } : { number, url },
      );
  },
});
