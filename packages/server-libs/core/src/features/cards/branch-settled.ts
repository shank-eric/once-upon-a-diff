/** Whether a card's branch and story are settled: what compaction and `card settle` both ask of git and the review record. */
import {
  defaultBranchRefOf,
  isAncestor,
  isCherryPicked,
  refTip,
} from '@once-upon-a-diff/adapters/git';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { isAutoMark, isLapsed } from '@once-upon-a-diff/stories/story-state';

export type CheckoutOf = (repo: string | null | undefined) => string | null;
/** Every known checkout of a repo (a clone, its main one first). */
export type CheckoutsOf = (repo: string | null | undefined) => string[];

export type BranchVerdict = 'none' | 'unknown' | 'gone' | 'merged' | 'live';

function verdictIn(checkout: string, branch: string): BranchVerdict {
  const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].map((ref) =>
    refTip(checkout, ref),
  );
  if (refs.some((ref) => ref.state === 'failed')) {
    return 'unknown';
  }
  const tips = refs.flatMap((ref) => (ref.state === 'found' ? ref.sha : []));
  if (!tips.length) {
    return 'gone';
  }
  const main = defaultBranchRefOf(checkout);
  const mains = main ? [`refs/heads/${main.name}`, main.ref] : [];
  // deploy-local cherry-picks, so a deployed branch is merged when main has every one of its commits, not only when it is behind main
  const merged = tips.every((tip) =>
    mains.some((ref) => isAncestor(checkout, tip, ref) || isCherryPicked(checkout, ref, tip)),
  );
  return merged ? 'merged' : 'live';
}

/** One verdict over the checkouts: live in any one is live; else a checkout git could not read makes it unknown; else merged in any, else gone. */
export function branchVerdict(item: BacklogItem, checkoutsOf: CheckoutsOf): BranchVerdict {
  if (!item.branch) {
    return 'none';
  }
  const checkouts = checkoutsOf(item.repo);
  if (!checkouts.length) {
    return 'unknown';
  }
  const verdicts = checkouts.map((checkout) => verdictIn(checkout, item.branch as string));
  return (['live', 'unknown', 'merged'] as const).find((one) => verdicts.includes(one)) ?? 'gone';
}

/**
 * Whether the card's branch is gone (no local and no origin ref) or merged into the default branch, or it has none. A repo whose
 * checkout is unknown, or that git cannot read, cannot say, so the card stays.
 */
export function branchSettled(item: BacklogItem, checkoutOf: CheckoutOf): boolean {
  const verdict = branchVerdict(item, (repo) => {
    const checkout = checkoutOf(repo);
    return checkout ? [checkout] : [];
  });
  return ['none', 'gone', 'merged'].includes(verdict);
}

/** Whether the card has no story, or its story has an approval that has not lapsed or a mark a check made (landed). A story record that cannot be read is not. */
export function storySettled(item: BacklogItem, stories: StoryStore): boolean {
  if (!item.story) {
    return true;
  }
  const record = readReviewRecord(stories, item.story);
  if (!record) {
    return false;
  }
  const approved = !!record.approval && !isLapsed(record.approval);
  return approved || isAutoMark(record.mark?.by);
}
