/** The read-only check that lands a card: the PR for a branch that merged into the repo's default branch (ghMergedCheck). */
import { github } from '@once-upon-a-diff/foundation/gh';
import type { LandingPulls } from '@once-upon-a-diff/adapters/host-types';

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

type Pull = LandingPulls['pulls'][number];

/**
 * The real check. A PR counts when its head is in this repo (a fork's branch of the same name is someone else's work, which
 * github.landingPulls drops) and it merged into the repo's default branch (a stacked PR merged into another branch has not
 * shipped the card). The newest by merge time wins. A merge, a squash and a rebase all answer with the commit they made on
 * the base.
 */
export const ghMergedCheck: MergedCheck = async (repo, branch) => {
  const { defaultBranch, pulls: own } = await github.landingPulls(repo, branch);
  const best = own
    .filter((pull) => pull.base === defaultBranch && pull.mergedAt && pull.mergeSha)
    .sort((first, second) =>
      (second.mergedAt as string).localeCompare(first.mergedAt as string),
    )[0];
  return best
    ? {
        number: best.number,
        merge_oid: best.mergeSha as string,
        merged_at: best.mergedAt as string,
        base: best.base,
      }
    : newestClosed(own);
};

/** The newest PR of the card's own repo closed without merging (into any base: a card whose PR was closed is not shipped by it), or null; null too while an own PR on the branch is open (a closed one replaced by a new one is not abandoned). */
function newestClosed(own: Pull[]): ClosedPr | null {
  if (own.some((pull) => !pull.mergedAt && !pull.closedAt)) {
    return null;
  }
  const best = own
    .filter((pull) => !pull.mergedAt && pull.closedAt)
    .sort((first, second) =>
      (second.closedAt as string).localeCompare(first.closedAt as string),
    )[0];
  return best ? { number: best.number, closed_at: best.closedAt as string } : null;
}
