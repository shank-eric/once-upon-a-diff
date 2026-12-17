import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { branchKey } from '@once-upon-a-diff/terms/ids';
import { findTree } from '../worktrees/worktrees.ts';
import type { BoardCard, PrInfo } from '@once-upon-a-diff/contracts/types';
import { isShipped, shippedAtMs } from '@once-upon-a-diff/terms/shipped';
import { isShippedPast } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import type { BuildContext, Work } from './types.ts';
import type { CardFacts } from './story-card.ts';

/** A PR with no author yet is let through so a session's card doesn't flicker; someone else's draft is never shown. */
export const isShown = (pr: PrInfo, forYou: { story: boolean; building: boolean }): boolean =>
  pr.author === null ||
  pr.mine ||
  (!pr.draft && (pr.review_requested || forYou.story || forYou.building));

/** What GitHub hasn't told yet about an open PR: just its number, so the card can sit in the PR open column. */
const stubPr = (repo: string, number: number, title: string, branch: string | null): PrInfo => ({
  number,
  url: prUrl(repo, number),
  title,
  state: 'open',
  draft: false,
  branch,
  author: null,
  mine: false,
  review_requested: false,
  approvals: 0,
  required: null,
  review: null,
  checks: null,
  merge: null,
  merged_at: null,
  unresolved: 0,
  viewer_at: null,
  others_at: null,
});

function aheadFor(
  ctx: BuildContext,
  facts: CardFacts,
  repo: string,
  branch: string,
): BoardCard['ahead'] {
  const found = facts.localCheckouts.get(branchKey(repo, branch));
  if (found) {
    return ctx.facts.looks.aheadFor(found, branch);
  }
  const tree = findTree(facts.trees, repo, branch);
  return tree?.unpushed
    ? ctx.facts.looks.aheadFor({ story: null, checkout: tree.path, count: tree.unpushed }, branch)
    : null;
}

/** How old GitHub's last answer about a PR can be before its card says so (5 x the watcher's 3 minute cache). */
export const UNCONFIRMED_MS = 5 * GITHUB_WINDOWS.watcherCache;

/** The PR a work shows from what GitHub last said, a stub while it has not answered, or null for a work with no PR. */
export function prOf(ctx: BuildContext, work: Work): PrInfo | null {
  if (!work.repo || !work.number) {
    return null;
  }
  const { nowMs } = ctx;
  // a merged PR past `board_done_hours` is dropped below, so GitHub is not asked about it again
  const mergedMs = shippedAtMs(work.mergedAt);
  const cached = ctx.facts.review.info(work.repo, work.number);
  if (cached?.state !== 'closed' && !isShippedPast(mergedMs, nowMs, ctx.settings.doneHours)) {
    ctx.facts.review.kickInfo(work.repo, work.number, nowMs);
  }
  const known = ctx.facts.review.info(work.repo, work.number);
  if (known) {
    return known;
  }
  if (work.mergedAt) {
    return {
      ...stubPr(work.repo, work.number, work.title || '', work.branch),
      state: 'merged',
      merged_at: work.mergedAt,
    };
  }
  return stubPr(work.repo, work.number, work.title || `${work.repo}#${work.number}`, work.branch);
}

/** A merge with no `merged_at` uses when we noticed it (`work.mergedAt`); with neither time it is over. */
export function isOver(pr: PrInfo, work: Work, nowMs: number, hours: number): boolean {
  if (pr.state === 'closed') {
    return true;
  }
  if (!isShipped({ pr })) {
    return false;
  }
  const mergedMs = shippedAtMs(pr.merged_at, work.mergedAt);
  return Number.isNaN(mergedMs) || isShippedPast(mergedMs, nowMs, hours);
}

/** Whether the card's PR is old: GitHub never answered about it, or hasn't lately (a loaded answer is judged by its own age). */
export function isUnconfirmed(ctx: BuildContext, work: Work, pr: PrInfo | null): boolean {
  if (pr?.state !== 'open' || !work.repo || !work.number) {
    return false;
  }
  const answeredAt = ctx.facts.review.infoAt(work.repo, work.number);
  return (
    answeredAt !== undefined && (answeredAt === null || ctx.nowMs - answeredAt > UNCONFIRMED_MS)
  );
}

/** An open PR's commits ahead of origin, from the checkout of a local story of its branch or the worktree on it. */
export function openPrAhead(
  ctx: BuildContext,
  facts: CardFacts,
  work: Work,
  { pr, branch }: { pr: PrInfo | null; branch: string | null | undefined },
): BoardCard['ahead'] {
  if (pr?.state !== 'open' || !branch || !work.repo) {
    return null;
  }
  return aheadFor(ctx, facts, work.repo, branch);
}
