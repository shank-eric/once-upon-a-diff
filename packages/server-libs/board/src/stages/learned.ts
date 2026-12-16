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
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { LearnedCard, LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import { findCard, recordedCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { isLanded } from '@once-upon-a-diff/state/queues/backlog/card-state';
import type { SessionLearned } from './sessions.ts';
import type { BuildContext, Work } from './types.ts';
import { recordedOf } from './works.ts';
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

/** Whether a PR may be written onto this card: one with no PR yet, for an open PR, or for a merged one only when the card holds this work's own story. */
const mayLinkPr = (
  card: BacklogItem,
  pr: { ended: boolean; merged: boolean },
  story: string | null,
): boolean => !card.pr && (!pr.ended || (pr.merged && !!story && card.story === story));

/** The checkout of `branch` among a session's repo's worktrees, or null. */
async function worktreeOn(
  ctx: BuildContext,
  cwds: string[],
  branch: string,
): Promise<string | null> {
  for (const cwd of cwds) {
    const trees: Worktree[] = await ctx.facts.git.worktreesOf(cwd, ctx.nowMs);
    const found = trees.find((tree) => tree.branch === branch);
    if (found) {
      return found.path;
    }
  }
  return null;
}

export async function learnCards(
  ctx: BuildContext,
  works: Map<string, Work>,
  sessions: SessionLearned[],
  stored: BacklogItem[] = [],
): Promise<LearnedCards> {
  const { nowMs } = ctx;
  const review = ctx.facts.review;
  const cards: LearnedCard[] = [];
  const ended: LearnedCards['ended'] = [];
  const open: LearnedCards['open'] = [];
  const building = ctx.builds
    .pending()
    .filter(
      (build) => ctx.builds.stateOf(build, nowMs) === 'building' && build.repo && build.number,
    );
  const cwdsOf = new Map<string, string[]>();
  for (const one of sessions) {
    if (one.workKey) {
      cwdsOf.set(one.workKey, [...(cwdsOf.get(one.workKey) ?? []), one.cwd]);
    }
  }
  const requested = review.requested();
  for (const work of works.values()) {
    if (!work.repo) {
      continue;
    }
    const info = work.number ? review.info(work.repo, work.number) : null;
    const branch = work.branch ?? info?.branch ?? null;
    const merged = !!work.mergedAt || isShipped({ pr: info });
    const ends = merged || info?.state === 'closed';
    const story = work.story?.id ?? work.local?.id ?? null;
    // the card the keeper would write this PR to, when the PR may be linked onto it (a PR that ended links only the card of its own story)
    const recorded = recordedOf(work) ?? null;
    const target =
      info && work.number
        ? (recordedCard(stored, { repo: work.repo, number: work.number, recorded }) ??
          findCard(
            stored.filter((card) => !card.pr || card.pr === work.number),
            { source: 'pr', repo: work.repo, pr: work.number, branch },
          ))
        : undefined;
    const unlinked = !!target && mayLinkPr(target, { ended: !!ends, merged }, story);
    if (ends && work.number) {
      ended.push({ repo: work.repo, number: work.number });
    }
    if (ends && !unlinked) {
      continue;
    }
    if (work.number && info?.state === 'open') {
      open.push({ repo: work.repo, number: work.number });
    }
    if (!branch || NON_WORK_BRANCHES.has(branch)) {
      continue;
    }
    const asked = building.some(
      (build) => sameRepo(build.repo, work.repo) && build.number === work.number,
    );
    const created = requested.find(
      (one) => sameRepo(one.repo, work.repo) && one.number === work.number,
    )?.created_at;
    const fresh =
      !!info?.mine &&
      !!created &&
      nowMs - Date.parse(created) <= NEW_PR_MS &&
      nowMs >= Date.parse(created);
    const named = !!story || asked || work.sessions.length > 0;
    if (!named && !fresh && !unlinked) {
      continue;
    }
    const pr = info ? work.number : null;
    const source = pr ? 'pr' : 'story';
    cards.push({
      kind: 'work',
      source: pr || story ? source : 'session',
      title: info?.title ?? work.story?.title ?? work.local?.title ?? work.title ?? branch,
      repo: work.repo,
      branch,
      worktree: await worktreeOn(ctx, cwdsOf.get(work.key) ?? [], branch),
      pr,
      asked: pr ? null : (work.number ?? null),
      story,
      recorded,
      session: work.sessions[0]?.card.id ?? null,
    });
  }
  for (const one of sessions) {
    if (
      one.workKey ||
      one.hasRun ||
      !one.repoAnswered ||
      !one.repo ||
      !one.branch ||
      NON_WORK_BRANCHES.has(one.branch)
    ) {
      continue;
    }
    cards.push({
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
  return { cards, ended, open };
}
