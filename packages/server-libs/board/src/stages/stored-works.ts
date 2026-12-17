import { prWorkKey } from '@once-upon-a-diff/terms/ids';
import { isShipped, shippedAtMs } from '@once-upon-a-diff/terms/shipped';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import {
  isDropped,
  isLanded,
  isListed,
  isShippedPast,
  isShippedWithin,
  shippedAt,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { isForeignOpenPr, localWaitsOnReview } from '../columns/index.ts';
import type { PrWatcher } from './pr-watcher.ts';
import type { BuildContext, Work } from './types.ts';
import { branchOfWork, isBranchWithLocalStory, type Start } from './work-basics.ts';

/** A work found for a card's PR (by number, or by the card's branch): the card's PR is not doubled. */
function workOfCard(
  review: PrWatcher,
  works: Map<string, Work>,
  card: BacklogItem & { repo: string },
): Work | undefined {
  return [...works.values()].find(
    (work) =>
      work.repo &&
      sameRepo(work.repo, card.repo) &&
      (work.number === card.pr || (!!card.branch && branchOfWork(review, work) === card.branch)),
  );
}

function startLandedCardWork(
  ctx: BuildContext,
  works: Map<string, Work>,
  start: Start,
  card: BacklogItem & { repo: string; pr: number },
): void {
  const landedMs = shippedAt(card, undefined, NaN) ?? NaN;
  const found = workOfCard(ctx.facts.review, works, card);
  if (found?.mergedAt) {
    // the earlier of the two times wins, as the fold does: a landing written later than the merge does not move it
    if (landedMs < shippedAtMs(found.mergedAt)) {
      found.mergedAt = card.landed_at;
    }
  } else if (!found && isShippedWithin(landedMs, ctx.nowMs, ctx.settings.doneHours)) {
    start({
      key: prWorkKey(card.repo, card.pr),
      repo: card.repo,
      number: card.pr,
      branch: card.branch,
      story: null,
      mergedAt: card.landed_at,
      title: card.title,
      built: true,
    });
  }
}

/** The work of an open stored card whose PR no story or GitHub list found: GitHub's cached answer wins over the card's. */
function startOpenCardWork(
  ctx: BuildContext,
  start: Start,
  card: BacklogItem & { repo: string; pr: number },
): void {
  const { nowMs } = ctx;
  const review = ctx.facts.review;
  // a renamed head shows its new branch, and a PR it says merged carries its merge time (so a long-merged one is not asked about again)
  const known = review.info(card.repo, card.pr);
  const mergedMs = shippedAtMs(known?.merged_at);
  const settled =
    known?.state === 'closed' ||
    (isShipped({ pr: known }) && isShippedPast(mergedMs, nowMs, ctx.settings.doneHours));
  if (!settled) {
    review.kickInfo(card.repo, card.pr, nowMs);
  }
  start({
    key: prWorkKey(card.repo, card.pr),
    repo: card.repo,
    number: card.pr,
    branch: known?.branch ?? card.branch,
    story: null,
    mergedAt: known && isShipped({ pr: known }) ? known.merged_at : null,
    title: card.title,
    built: false,
  });
}

/** On someone else's open PR the story is not retired by the watcher's `pr` mark; own, merged and approved ones stay. */
function giveBranchWorkItsPr(
  ctx: BuildContext,
  work: Work,
  card: BacklogItem & { repo: string; pr: number },
): void {
  if (!isBranchWithLocalStory(work) || !sameRepo(work.repo, card.repo)) {
    return;
  }
  const review = ctx.facts.review;
  review.kickInfo(card.repo, card.pr, ctx.nowMs);
  const known = review.info(card.repo, card.pr);
  if (isForeignOpenPr(known) && localWaitsOnReview(work.local, known)) {
    work.number = card.pr;
  }
}

export interface StoredWorksOptions {
  ctx: BuildContext;
  works: Map<string, Work>;
  start: Start;
  stored: BacklogItem[];
  localStoryList: InboxLocalStory[];
}

type PlacedCard = BacklogItem & { repo: string; pr: number };

function startStoredWork(
  { ctx, works, start, localStoryList }: StoredWorksOptions,
  card: PlacedCard,
): void {
  if (isLanded(card)) {
    // a listed card lands through deploy or MergeLander and is drawn as a card, not as a PR's work
    if (!isListed(card)) {
      startLandedCardWork(ctx, works, start, card);
    }
    return;
  }
  // a PR GitHub's lists or a story already found, or a branch's work that has the PR's number or branch, is not doubled
  const there = workOfCard(ctx.facts.review, works, card);
  if (there) {
    giveBranchWorkItsPr(ctx, there, card);
  } else {
    startOpenCardWork(ctx, start, card);
  }
  const work = there ?? (works.get(prWorkKey(card.repo, card.pr)) as Work);
  const told = card.story ? localStoryList.find((local) => local.id === card.story) : undefined;
  if (told && !work.story && !work.local && !work.mergedAt) {
    work.local = told;
  }
}

export function startStoredWorks(options: StoredWorksOptions): void {
  for (const card of options.stored) {
    if (!isDropped(card) && card.repo && card.pr) {
      startStoredWork(options, { ...card, repo: card.repo, pr: card.pr });
    }
  }
}
