import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';
import type { BranchPr, RequestedPr } from '@once-upon-a-diff/core/features/review/github-checks';
import type { ReviewSnapshot } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { InboxStory, PrInfo } from '@once-upon-a-diff/contracts/types';

/**
 * What the board asks of the GitHub watcher (review/github-watcher.ts's AutoReview): it reads what it has and never waits.
 * Every kick takes the caller's clock (the board's `nowMs`), so a board on a fake clock never stamps an ask on the real one.
 */
export interface PrWatcher {
  /** set by the Board: called after a background write to a story's mark or approval, so the next poll shows it */
  onWrite?: (() => void) | null;
  /** a copy of what it knows, for a build to read as data (facts.ts) */
  snapshot(): ReviewSnapshot;
  kick(stories: InboxStory[], now: number): void;
  kickInfo(repo: string, number: number, now: number): void;
  kickBranch(repo: string, branch: string, checkout: string, now: number, heads?: string[]): void;
  kickLocal(list: LocalEntry[], now: number): void;
  kickRequested(now: number): void;
  requested(): RequestedPr[];
  info(repo: string, number: number): PrInfo | null;
  /** When GitHub last answered about the PR (this run or the kept file), null when it never has. */
  infoAt(repo: string, number: number): number | null;
  branchPr(repo: string, branch: string): BranchPr | null | undefined;
  /** When GitHub last answered about the branch's PR, null when it never has. */
  branchAt(repo: string, branch: string): number | null;
}

/** A watcher that knows nothing (the CLI's one-off count, which has no cache to read). */
export const noPrWatcher: PrWatcher = {
  snapshot: () => ({ infos: new Map(), branches: new Map(), requested: [] }),
  kick: () => undefined,
  kickInfo: () => undefined,
  kickBranch: () => undefined,
  kickLocal: () => undefined,
  kickRequested: () => undefined,
  requested: () => [],
  info: () => null,
  infoAt: () => null,
  branchPr: () => undefined,
  branchAt: () => null,
};
