/**
 * What a build learned about each piece of work (ADR-29, branch B), for the card keeper: the facts the stages already found, as
 * `LearnedCards`. It reads and writes nothing (the Board hands the answer to the keeper); it runs last, so every session is on its work.
 *
 * A work (a PR, a branch with a story, a PR a build was asked for) is learned when it has a branch, a story, a build in flight, a session on it,
 * or, for a PR of yours, when GitHub says it was opened in the last 24 hours: any other open PR (an old one of yours, one that waits on
 * you with no work) is not stored, the board keeps finding it from GitHub's lists. A merged or closed work is learned only to link its
 * PR onto the open card it belongs to (a merged PR onto the card that holds this work's own story, a closed one onto none): its number
 * goes in `ended`, so new work on the branch name is a new card (and a PR GitHub says is open goes in `open`). A session standing alone is learned only on a feature branch of a repo
 * GitHub's lookup answered for (a session on main, or whose lookup timed out, is not), and not when a run of its own is open (its
 * agent card is the card). An editor, a listener, the voice session and a blank session are never learned.
 */
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import { isLanded } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { SessionLearned } from './sessions.ts';
import type { BuildContext, Work } from './types.ts';
import { hasRepo, learnWork, worktreeOn, type Learning } from './learned-work.ts';
import { NEW_PR_MS } from '@once-upon-a-diff/terms/run-windows';

/** A PR of yours opened this recently is a card of its own, with no story or session (the window is terms/run-windows). */
export { NEW_PR_MS };

/** The ids of the started cards whose work merged with no merge time and no landing, and that carry no first-noticed time yet. */
export function mergeNoticedOf(
  items: BacklogItem[],
  links: Map<string, BoardStartedLinks>,
): string[] {
  return items
    .filter((item) => {
      const link = links.get(item.id);
      return (
        item.state === 'started' &&
        !isLanded(item) &&
        !item.merge_noticed_at &&
        !!link?.merged &&
        !link.merged_at
      );
    })
    .map((item) => item.id);
}

const buildingNow = (ctx: BuildContext): Learning['building'] =>
  ctx.builds
    .pending()
    .filter(
      (build) => ctx.builds.stateOf(build, ctx.nowMs) === 'building' && build.repo && build.number,
    );

function cwdsByWork(sessions: SessionLearned[]): Map<string, string[]> {
  const cwdsOf = new Map<string, string[]>();
  for (const one of sessions) {
    if (one.workKey) {
      cwdsOf.set(one.workKey, [...(cwdsOf.get(one.workKey) ?? []), one.cwd]);
    }
  }
  return cwdsOf;
}

const isLearnedSession = (
  one: SessionLearned,
): one is SessionLearned & { repo: string; branch: string } =>
  !one.workKey &&
  !one.hasRun &&
  one.repoAnswered &&
  hasRepoAndBranch(one) &&
  !NON_WORK_BRANCHES.has(one.branch);

export async function learnCards(
  ctx: BuildContext,
  works: Map<string, Work>,
  sessions: SessionLearned[],
  stored: BacklogItem[] = [],
): Promise<LearnedCards> {
  const out: LearnedCards = { cards: [], ended: [], open: [] };
  const learning: Learning = {
    building: buildingNow(ctx),
    cwdsOf: cwdsByWork(sessions),
    requested: ctx.facts.review.requested(),
    stored,
  };
  for (const work of works.values()) {
    if (hasRepo(work)) {
      await learnWork(ctx, work, learning, out);
    }
  }
  for (const one of sessions) {
    if (isLearnedSession(one)) {
      out.cards.push({
        kind: 'session',
        source: 'session',
        title: one.title,
        repo: one.repo,
        branch: one.branch,
        worktree: await worktreeOn(ctx, [one.cwd], one.branch),
        pr: null,
        story: null,
        session: one.session,
      });
    }
  }
  return out;
}
