import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { isLaterRound } from '@once-upon-a-diff/state/queues/backlog/round';
import { isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import type { BoardCard, InboxLocalStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { ColumnInput } from './column-input.ts';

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

/**
 * A card with a local story and no PR: the Mac's side, before GitHub has the work. Whether it is Ready, Ready to ship or Done
 * is `columnOf`'s call; this is only the shape they share.
 */
export function isLocalStoryCard<T extends Pick<BoardCard, 'story' | 'pr'>>(
  card: T,
): card is T & { story: BoardLocalStory; pr: null } {
  return card.story?.kind === 'local' && !card.pr;
}

/**
 * A card that could be Ready, which is the cards whose branch can have moved past what you were to review (stages/moved.ts): a
 * work or session card with a local story and no PR, on a repo and branch, not landed, and not approved (that is Ready to ship).
 * A local story has no reviewed state (`isReviewed`). `columnOf` has other ways into Ready (an agent's `[review]`, a story
 * that is unread though reviewed) that are not about a moving branch, so this is the narrower rule, not a copy of it.
 */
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

/**
 * Whether the card's work is on the Mac's side: it has no PR, or it is in a later round (`isLaterRound`: its branch has commits not pushed
 * yet, on your PR or on a foreign one with a local story).
 */
export function onLocalSide({ pr, ahead }: Pick<ColumnInput, 'pr' | 'ahead'>): boolean {
  return !pr || isLaterRound({ pr }, ahead);
}

/**
 * An open PR that GitHub says someone else wrote (Dependabot, a colleague): not the place your local story is reviewed. A stub
 * PR (no author yet) is not known to be anyone's, so it is not foreign. Who committed or pushed does not matter.
 */
export function isForeignOpenPr(pr: Pick<PrInfo, 'state' | 'author' | 'mine'> | null): boolean {
  return !!pr && pr.state === 'open' && pr.author !== null && !pr.mine;
}

/**
 * Whether the branch's commits not on origin count for the card's column: the PR is open and is yours, or is someone else's and a
 * local story stands on the checkout (`ahead.story`), so approving it ships the commits on top of their branch. Without a
 * local story a foreign PR's checkout is no news (a PR story keeps the GitHub side's rules).
 */
export function countsAhead(
  pr: Parameters<typeof isForeignOpenPr>[0],
  ahead: { story: string | null } | null | undefined,
): boolean {
  if (!ahead || pr?.state !== 'open') {
    return false;
  }
  return !!pr.mine || (isForeignOpenPr(pr) && !!ahead.story);
}

/**
 * A local story that still waits on your review on its card: not approved, and not yet reviewed. On someone else's open PR
 * (`isForeignOpenPr`) the watcher's `pr` mark (a PR exists, true of Dependabot's too) is not a review, so it waits until you
 * approve it. The one rule for reviewed-ness of a local story on a card (works, cards and the story's `reviewed` flag).
 */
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
