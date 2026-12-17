import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { isLaterRound } from '@once-upon-a-diff/state/queues/backlog/round';
import { isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import type { BoardCard, InboxLocalStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { ColumnInput } from './input.ts';

/** When you last acted on the PR (ms): on GitHub, or by marking its story reviewed by hand. null when there is no sign. */
function baselineOf({ pr, story }: Pick<ColumnInput, 'pr' | 'story'>): number | null {
  const times = [
    pr?.viewer_at ? Date.parse(pr.viewer_at) : null,
    story?.manualReviewedAt ?? null,
  ].filter((time): time is number => time !== null && !Number.isNaN(time));
  return times.length ? Math.max(...times) : null;
}

/** Whether someone asked something of you since your last activity (needs a sign of that activity to compare with). */
export function isBackToYou(input: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  const baseline = baselineOf(input);
  const others = input.pr?.others_at ? Date.parse(input.pr.others_at) : NaN;
  return baseline !== null && !Number.isNaN(others) && others > baseline;
}

type BoardLocalStory = NonNullable<BoardCard['story']> & { kind: 'local' };

export function isLocalStoryCard<T extends Pick<BoardCard, 'story' | 'pr'>>(
  card: T,
): card is T & { story: BoardLocalStory; pr: null } {
  return card.story?.kind === 'local' && !card.pr;
}

/** Narrower than columnOf's other ways into Ready (an agent's `[review]`, an unread reviewed story): only a moving branch. */
export function couldBeReady(
  card: BoardCard,
): card is BoardCard & { story: BoardLocalStory; pr: null; repo: string; branch: string } {
  return (
    card.kind !== 'agent' &&
    isLocalStoryCard(card) &&
    !card.landed &&
    !card.story.approved_at &&
    hasRepoAndBranch(card)
  );
}

/** Whether a story counts as reviewed: a PR story's own state, and for a local one only a check's mark (`pr`, `delivered`), never a hand mark. */
export function isReviewed(story: NonNullable<ColumnInput['story']>): boolean {
  return story.reviewed;
}

/** Whether someone asked something of you on your PR: GitHub requests your review, or they wrote since your last activity. */
export function isAskedOfYou(input: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  return !!input.pr && (isBackToYou(input) || input.pr.review_requested);
}

/** A local story whose card landed (`backlog done`) with no PR: Done, approved or not. */
export function isLandedLocal({ story, pr }: Pick<ColumnInput, 'story' | 'pr'>): boolean {
  return !!story?.local && !!story.landed && !pr;
}

export function onLocalSide({ pr, ahead }: Pick<ColumnInput, 'pr' | 'ahead'>): boolean {
  return !pr || isLaterRound({ pr }, ahead);
}

/** A stub PR (no author yet) is not known to be anyone's, so it is not foreign. */
export function isForeignOpenPr(pr: Pick<PrInfo, 'state' | 'author' | 'mine'> | null): boolean {
  return !!pr && pr.state === 'open' && pr.author !== null && !pr.mine;
}

/** Without a local story a foreign PR's checkout is no news: a PR story keeps the GitHub side's rules. */
export function countsAhead(
  pr: Parameters<typeof isForeignOpenPr>[0],
  ahead: { story: string | null } | null | undefined,
): boolean {
  if (!ahead || pr?.state !== 'open') {
    return false;
  }
  return !!pr.mine || (isForeignOpenPr(pr) && !!ahead.story);
}

/** On someone else's open PR the watcher's `pr` mark is not a review: it waits until you approve. */
export function localWaitsOnReview(
  local: InboxLocalStory,
  pr: Parameters<typeof isForeignOpenPr>[0],
): boolean {
  return !local.approved_at && (isForeignOpenPr(pr) || !isReviewedStory(local));
}

/** A local story approved for its current head, with no PR yet (or a PR with commits not pushed): ready to ship. */
export function isApprovedLocal(input: Pick<ColumnInput, 'story' | 'pr' | 'ahead'>): boolean {
  return !!input.story?.local && !!input.story.approved && onLocalSide(input);
}
