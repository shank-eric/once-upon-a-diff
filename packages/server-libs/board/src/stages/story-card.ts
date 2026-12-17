import { branchKey } from '@once-upon-a-diff/terms/ids';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { isAutoDone, isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import { requestFor } from '@once-upon-a-diff/state/queues/requests/progress';
import { countsAhead, localWaitsOnReview } from '../columns/index.ts';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import type {
  BoardCard,
  InboxLocalStory,
  InboxStory,
  PrInfo,
} from '@once-upon-a-diff/contracts/types';
import type { BuildContext, Work } from './types.ts';

/** What the cards read of the stories, worked out once per build (works.ts reads the stories, the inbox the answers). */
export interface CardFacts {
  /** each story's questions whose answer you haven't read */
  unreadById: Map<string, number>;
  /** the newest local story's checkout for each repo and branch, for a PR card's commits-ahead count */
  localCheckouts: Map<string, { story: string; checkout: string }>;
  /** the local stories by id, for the story an ahead card shows */
  localById: Map<string, InboxLocalStory>;
  /** the worktrees the scanner knows, for the commits-ahead count of a branch with no local story */
  trees: WorktreeFacts[];
}

/** Built after you last opened or reviewed it (never opened: it is ready for review, not back to you). */
const isUnread = (story: Pick<InboxStory, 'built_at' | 'seen_at'>): boolean =>
  !!story.seen_at && Date.parse(story.built_at) > Date.parse(story.seen_at);

/**
 * Whether a story was built after you last opened it. A local story marked done by a check (its branch has a PR, it is in
 * the default branch, or it went idle) stays done through a rebuild: its work has left, or nobody is looking.
 */
const unreadOf = (story: InboxStory | InboxLocalStory): boolean =>
  isUnread(story) && ('number' in story || !isAutoDone(story));

/** What a session is doing for the work's story: building, rebuilding or fixing for it (claimed), or a skeleton still being written. */
export function buildingOf(
  ctx: BuildContext,
  work: Work,
  story: InboxStory | InboxLocalStory | null,
): BoardCard['building'] {
  // a session is building, rebuilding or fixing for it (claimed): the PR sits in Working, whatever the sessions' branches
  const request =
    work.repo && work.number
      ? requestFor(
          ctx.home,
          ctx.builds,
          {
            repo: work.repo,
            number: work.number,
            story: work.story?.id ?? null,
          },
          ctx.nowMs,
        )
      : null;
  if (request?.state === 'building') {
    return { kind: request.kind, since: request.claimed_at, by: request.claimed_by };
  }
  // a story published as a skeleton is still being written: it is not built until every chapter has its text
  if (story && (story.unwritten ?? 0) > 0) {
    return { kind: 'write', since: story.built_at, by: null };
  }
  return null;
}

/** A local story alone (no session, no PR) is a card only while there is something to review in it. */
export function localToReview(
  facts: CardFacts,
  work: Work,
  story: InboxStory | InboxLocalStory | null,
  pr: PrInfo | null,
): boolean {
  const local = work.local;
  if (!local || story !== local) {
    return false;
  }
  return (
    localWaitsOnReview(local, pr) ||
    unreadOf(local) ||
    !!local.approved_at ||
    !!facts.unreadById.get(local.id)
  );
}

/** Whether a story counts as reviewed on the card: a local story's answer is `localWaitsOnReview`'s. */
function isReviewedOnCard(story: InboxStory | InboxLocalStory, pr: PrInfo | null): boolean {
  return isReviewedStory(story) && ('number' in story || !localWaitsOnReview(story, pr));
}

export function storyView(
  story: InboxStory | InboxLocalStory | null,
  facts: CardFacts,
  pr: PrInfo | null,
): BoardCard['story'] {
  if (!story) {
    return null;
  }
  return {
    id: story.id,
    kind: 'number' in story ? ('pr' as const) : ('local' as const),
    url: 'number' in story ? story.url : null,
    // a local story has no hand mark: only a check's (its PR, or its head already in the default branch) counts
    reviewed: isReviewedOnCard(story, pr),
    // built after you last opened or reviewed it (never opened: it is ready for review, not back to you)
    unread: unreadOf(story),
    unread_answers: facts.unreadById.get(story.id) ?? 0,
    approved_at: 'number' in story ? null : story.approved_at,
    ...(isStorylessReview(story) ? { storyless: true as const } : {}),
    ...(!('number' in story) && story.pr_draft ? { pr_draft: true as const } : {}),
  };
}

/** While the PR's branch is ahead in a way that counts (countsAhead), the local story of that branch stands for the card: it is the one to review and approve. */
export function aheadStoryOf(
  facts: CardFacts,
  ahead: BoardCard['ahead'],
  pr: PrInfo | null,
): InboxLocalStory | undefined {
  return ahead?.story && countsAhead(pr, ahead) ? facts.localById.get(ahead.story) : undefined;
}

/** A local story that is a storyless review (a by-folder local story): Build story still tells one. */
export function isStorylessReview(story: InboxLocalStory | InboxStory | null): boolean {
  return !!story && !('number' in story) && !!story.storyless;
}

/** A storyless review's card's branch and checkout, so Review can re-pin it when no session is on the branch. */
export function storylessCheckout(
  facts: CardFacts,
  story: InboxLocalStory | InboxStory | null,
  pr: PrInfo | null,
  where: { repo: string | null; branch: string | null },
): { review: { branch: string; path: string } } | null {
  if (!isStorylessReview(story) || pr || !hasRepoAndBranch(where)) {
    return null;
  }
  const local = facts.localCheckouts.get(branchKey(where.repo, where.branch));
  return local ? { review: { branch: where.branch, path: local.checkout } } : null;
}
