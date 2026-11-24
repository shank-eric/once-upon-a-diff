/** The read-only GraphQL check that lands a card: the PR for a branch that merged into the repo's default branch (ghMergedCheck). */
import { ghGraphql } from '@once-upon-a-diff/foundation/gh';

/** A merged PR: its number, the commit it made on the base branch (the merge, the squash or the last rebased commit), when it merged and into what. */
export interface MergedPr {
  number: number;
  merge_oid: string;
  merged_at: string;
  base: string;
}
/** A PR closed without merging: its number and when GitHub closed it (a merged PR is never one of these: `merged_at` is absent). */
export interface ClosedPr {
  number: number;
  closed_at: string;
  merged_at?: undefined;
}
/** Whether the answer is a PR closed unmerged, not a merged one. */
export function isClosedUnmerged(pr: MergedPr | ClosedPr): pr is ClosedPr {
  return !pr.merged_at;
}
/** The merged PR a branch has (else its newest PR closed unmerged), or null. Rejects when GitHub can't be asked. */
export type MergedCheck = (repo: string, branch: string) => Promise<MergedPr | ClosedPr | null>;

interface Node {
  number: number;
  mergedAt: string | null;
  closedAt: string | null;
  baseRefName: string;
  mergeCommit: { oid: string } | null;
  headRepository: { nameWithOwner: string } | null;
}

// newest first, so the 20 are the latest PRs for the name, which is the one that counts
const MERGED_QUERY = `query($owner:String!,$name:String!,$branch:String!){
  repository(owner:$owner,name:$name){
    nameWithOwner defaultBranchRef{name}
    pullRequests(headRefName:$branch,first:20,states:[MERGED,CLOSED,OPEN],orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number mergedAt closedAt baseRefName mergeCommit{oid} headRepository{nameWithOwner}}}}}`;

/**
 * The real check: `gh api graphql`. A PR counts when its head is in this repo (a fork's branch of the same name is someone
 * else's work; the repo is the name GitHub answers with, since a renamed or transferred repo still answers its old name) and it merged into the repo's default branch (a stacked PR merged into another branch has not shipped the
 * card). The newest by merge time wins. A merge, a squash and a rebase all answer with the commit they made on the base.
 */
export const ghMergedCheck: MergedCheck = async (repo, branch) => {
  const [owner, name] = repo.split('/');
  const out = await ghGraphql<{
    data?: {
      repository: {
        nameWithOwner: string;
        defaultBranchRef: { name: string } | null;
        pullRequests: { nodes: Node[] };
      } | null;
    };
    errors?: { message: string }[];
  }>(MERGED_QUERY, { owner, name, branch }, { timeout: 30000 });
  const found = out.data?.repository;
  if (out.errors?.length || !found) {
    throw new Error(out.errors?.map((e) => e.message).join('; ') || 'no such repo');
  }
  const base = found.defaultBranchRef?.name;
  const home = (found.nameWithOwner || repo).toLowerCase();
  const own = found.pullRequests.nodes.filter(
    (node) => node.headRepository?.nameWithOwner.toLowerCase() === home,
  );
  const best = own
    .filter((node) => node.baseRefName === base && node.mergedAt && node.mergeCommit?.oid)
    .sort((first, second) =>
      (second.mergedAt as string).localeCompare(first.mergedAt as string),
    )[0];
  return best
    ? {
        number: best.number,
        merge_oid: (best.mergeCommit as { oid: string }).oid,
        merged_at: best.mergedAt as string,
        base: best.baseRefName,
      }
    : newestClosed(own);
};

/** The newest PR of the card's own repo closed without merging (into any base: a card whose PR was closed is not shipped by it), or null; null too while an own PR on the branch is open (a closed one replaced by a new one is not abandoned). */
function newestClosed(own: Node[]): ClosedPr | null {
  if (own.some((node) => !node.mergedAt && !node.closedAt)) {
    return null;
  }
  const best = own
    .filter((node) => !node.mergedAt && node.closedAt)
    .sort((first, second) =>
      (second.closedAt as string).localeCompare(first.closedAt as string),
    )[0];
  return best ? { number: best.number, closed_at: best.closedAt as string } : null;
}
