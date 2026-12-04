/** The PRs a branch has: its open and merged ones, and how it landed. */
import type { BranchPulls, CodeHost, LandingPulls } from '../host-types.ts';
import { failure, type GraphqlErrors, type Gh } from './run.ts';

const ownRepo = (node: { headRepository: { nameWithOwner: string } | null }, repo: string) =>
  node.headRepository?.nameWithOwner.toLowerCase() === repo.toLowerCase();

/** Open and merged PRs are asked for separately, so a long run of merged ones (up to 100 of each) can't push the open one out. */
const PR_FIELDS = 'number mergedAt headRefOid headRepository{nameWithOwner}';
/** a merged PR's last 20 commits are asked too, to find the story's head among them when GitHub added a later commit */
const MERGED_FIELDS = `${PR_FIELDS} commits(last:20){nodes{commit{oid}}}`;
const BRANCH_QUERY = `query($owner:String!,$name:String!,$branch:String!){
  repository(owner:$owner,name:$name){
    open:pullRequests(headRefName:$branch,first:100,states:[OPEN],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${PR_FIELDS}}}
    merged:pullRequests(headRefName:$branch,first:100,states:[MERGED],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${MERGED_FIELDS}}}}}`;

interface BranchNode {
  number: number;
  mergedAt: string | null;
  headRefOid: string;
  headRepository: { nameWithOwner: string } | null;
  commits?: { nodes: { commit: { oid: string } }[] };
}

// newest first, so the 20 are the latest PRs for the name, which is the one that counts
const LANDING_QUERY = `query($owner:String!,$name:String!,$branch:String!){
  repository(owner:$owner,name:$name){
    nameWithOwner defaultBranchRef{name}
    pullRequests(headRefName:$branch,first:20,states:[MERGED,CLOSED,OPEN],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number mergedAt closedAt baseRefName mergeCommit{oid} headRepository{nameWithOwner}}}}}`;

interface LandingNode {
  number: number;
  mergedAt: string | null;
  closedAt: string | null;
  baseRefName: string;
  mergeCommit: { oid: string } | null;
  headRepository: { nameWithOwner: string } | null;
}

export const branchPullsCalls = ({
  graphql,
}: Gh): Pick<CodeHost, 'pullsOfBranch' | 'landingPulls'> => ({
  async pullsOfBranch(repo, branch) {
    const [owner, name] = repo.split('/');
    const out = await graphql<
      GraphqlErrors & {
        data?: {
          repository: { open: { nodes: BranchNode[] }; merged: { nodes: BranchNode[] } } | null;
        };
      }
    >(BRANCH_QUERY, { owner, name, branch }, { timeout: 30000 });
    if (out.errors?.length || !out.data?.repository) {
      throw failure(out, 'no such repo');
    }
    const { open, merged } = out.data.repository;
    return {
      open: open.nodes
        .filter((node) => ownRepo(node, repo))
        .map(({ number, headRefOid }) => ({ number, headSha: headRefOid })),
      merged: merged.nodes
        .filter((node) => ownRepo(node, repo))
        .sort((first, second) => (second.mergedAt || '').localeCompare(first.mergedAt || ''))
        .map((node) => ({
          number: node.number,
          mergedAt: node.mergedAt,
          headSha: node.headRefOid,
          commitShas: (node.commits?.nodes ?? []).map((commit) => commit.commit.oid),
        })),
    } satisfies BranchPulls;
  },

  async landingPulls(repo, branch) {
    const [owner, name] = repo.split('/');
    const out = await graphql<
      GraphqlErrors & {
        data?: {
          repository: {
            nameWithOwner: string;
            defaultBranchRef: { name: string } | null;
            pullRequests: { nodes: LandingNode[] };
          } | null;
        };
      }
    >(LANDING_QUERY, { owner, name, branch }, { timeout: 30000 });
    const found = out.data?.repository;
    if (out.errors?.length || !found) {
      throw failure(out, 'no such repo');
    }
    // the repo is the name GitHub answers with, since a renamed or transferred repo still answers its old name
    const home = found.nameWithOwner || repo;
    return {
      defaultBranch: found.defaultBranchRef?.name ?? null,
      pulls: found.pullRequests.nodes
        .filter((node) => ownRepo(node, home))
        .map((node) => ({
          number: node.number,
          mergedAt: node.mergedAt,
          closedAt: node.closedAt,
          base: node.baseRefName,
          mergeSha: node.mergeCommit?.oid ?? null,
        })),
    } satisfies LandingPulls;
  },
});
