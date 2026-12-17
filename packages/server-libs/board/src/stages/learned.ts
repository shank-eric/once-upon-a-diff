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
