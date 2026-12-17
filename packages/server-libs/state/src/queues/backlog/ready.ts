/** Facts not asked yet read as unknown, which keeps each door's column; a branch moved past the reviewed commit is Working. */
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import type { BranchPr } from '@once-upon-a-diff/adapters/host-types';

/** `pr`: GitHub's answer for the branch (`unknown` until it has answered); `pushed`: null when no worktree fact says. */
export interface ReadyFacts {
  pr: 'open' | 'none' | 'unknown';
  pushed: boolean | null;
  /** the branch's tip has moved past the reviewed commit; absent when not known or not asked */
  working?: boolean;
  /** with `working`: the tip the branch moved to, and the worktree it is in (no run accounts for it: `Record as fix`) */
  moved?: { tip: string; path: string };
}

/** A shipped PR on another head branch is a restarted card's old landed one; an open PR is the card's whatever its head branch. */
export const notLandedElsewhere = <
  T extends Pick<PrInfo, 'branch' | 'state'> & { merged_at?: string | null },
>(
  info: T | null | undefined,
  branch: string | null | undefined,
): T | null =>
  info && (!info.branch || !branch || info.branch === branch || !isShipped({ pr: info }))
    ? info
    : null;

export const UNKNOWN_READY: ReadyFacts = { pr: 'unknown', pushed: null };

/** A closed PR is no PR for the columns; a merged one is left to the merge paths (unknown, so the door keeps its column). */
export function readyFactsOf(input: {
  branchPr: BranchPr | null | undefined;
  /** null while GitHub has not answered for the typed number, so a typo hides nothing */
  typedPr?: Pick<PrInfo, 'state'> | null;
  unpushed: number | null | undefined;
}): ReadyFacts {
  const { branchPr, typedPr, unpushed } = input;
  const pushed = typeof unpushed === 'number' ? unpushed === 0 : null;
  if (typedPr?.state === 'open' || branchPr?.state === 'open') {
    return { pr: 'open', pushed };
  }
  if (isShipped({ pr: typedPr }) || isShipped({ pr: branchPr })) {
    return { pr: 'unknown', pushed };
  }
  return { pr: branchPr === null ? 'none' : 'unknown', pushed };
}

export function readyColumn(
  facts: ReadyFacts,
  skipsReview = false,
): 'pr_open' | 'ship' | 'ready' | 'working' {
  if (facts.pr === 'open') {
    return 'pr_open';
  }
  if (skipsReview || (facts.pr === 'none' && facts.pushed === true)) {
    return 'ship';
  }
  return facts.working ? 'working' : 'ready';
}
