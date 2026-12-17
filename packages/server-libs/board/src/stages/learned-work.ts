import { existsSync } from 'node:fs';
import { linkedWorktrees } from '@once-upon-a-diff/adapters/git';
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import { NEW_PR_MS } from '@once-upon-a-diff/terms/run-windows';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { LearnedCard, LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { findCard, recordedCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { BuildContext, Work } from './types.ts';
import { recordedOf } from './works.ts';

/** Whether a PR may be written onto this card: one with no PR yet, for an open PR, or for a merged one only when the card holds this work's own story. */
const mayLinkPr = (
  card: BacklogItem,
  pr: { ended: boolean; merged: boolean },
  story: string | null,
): boolean => !card.pr && (!pr.ended || (pr.merged && !!story && card.story === story));

/** The checkout of `branch` among a session's repo's worktrees, or null; a folder gone from disk is not one (the kept list may still show it). */
export async function worktreeOn(
  ctx: BuildContext,
  cwds: string[],
  branch: string,
): Promise<string | null> {
  for (const cwd of cwds) {
    const trees: Worktree[] = await ctx.facts.git.worktreesOf(cwd, ctx.nowMs);
    const found = linkedWorktrees(trees).find(
      (tree) => tree.branch === branch && existsSync(tree.path),
    );
    if (found) {
      return found.path;
    }
  }
  return null;
}

export const hasRepo = (work: Work): work is Work & { repo: string } => !!work.repo;

export interface Learning {
  building: ReturnType<BuildContext['builds']['pending']>;
  cwdsOf: Map<string, string[]>;
  requested: ReturnType<BuildContext['facts']['review']['requested']>;
  stored: BacklogItem[];
}

/** The card the keeper would write a PR to: the one its story recorded, else the one its number or branch finds. */
function cardForPr(
  stored: BacklogItem[],
  work: Work & { repo: string; number: number },
  branch: string | null,
): BacklogItem | undefined {
  const recorded = recordedOf(work);
  return (
    recordedCard(stored, { repo: work.repo, number: work.number, recorded }) ??
    findCard(
      stored.filter((card) => !card.pr || card.pr === work.number),
      { source: 'pr', repo: work.repo, pr: work.number, branch },
    )
  );
}

const storyIdOf = (work: Work): string | null => work.story?.id ?? work.local?.id ?? null;

const isMerged = (work: Work, info: PrInfo | null): boolean =>
  !!work.mergedAt || isShipped({ pr: info });

function prFactsOf(ctx: BuildContext, work: Work & { repo: string }, stored: BacklogItem[]) {
  const info = work.number ? ctx.facts.review.info(work.repo, work.number) : null;
  const branch = work.branch ?? info?.branch ?? null;
  const merged = isMerged(work, info);
  const ends = merged || info?.state === 'closed';
  const target =
    info && work.number ? cardForPr(stored, { ...work, number: work.number }, branch) : undefined;
  const unlinked = !!target && mayLinkPr(target, { ended: !!ends, merged }, storyIdOf(work));
  return { info, branch, ends, unlinked };
}

type PrFacts = ReturnType<typeof prFactsOf>;

const isFreshPr = (info: PrInfo | null, created: string | undefined, nowMs: number): boolean =>
  !!info?.mine &&
  !!created &&
  nowMs - Date.parse(created) <= NEW_PR_MS &&
  nowMs >= Date.parse(created);

function isNamedWork(work: Work, building: Learning['building']): boolean {
  const asked = building.some(
    (build) => sameRepo(build.repo, work.repo) && build.number === work.number,
  );
  return !!storyIdOf(work) || asked || work.sessions.length > 0;
}

function noteAndKeeps(
  work: Work & { repo: string },
  { info, ends, unlinked }: PrFacts,
  out: LearnedCards,
): boolean {
  if (ends && work.number) {
    out.ended.push({ repo: work.repo, number: work.number });
  }
  if (ends && !unlinked) {
    return false;
  }
  if (work.number && info?.state === 'open') {
    out.open.push({ repo: work.repo, number: work.number });
  }
  return true;
}

function isStoredWork(
  ctx: BuildContext,
  work: Work & { repo: string },
  facts: PrFacts,
  learning: Learning,
): boolean {
  const created = learning.requested.find(
    (one) => sameRepo(one.repo, work.repo) && one.number === work.number,
  )?.created_at;
  const fresh = isFreshPr(facts.info, created, ctx.nowMs);
  return isNamedWork(work, learning.building) || fresh || facts.unlinked;
}

function sourceOf(pr: number | null, story: string | null): LearnedCard['source'] {
  if (pr) {
    return 'pr';
  }
  return story ? 'story' : 'session';
}

const titleOf = (work: Work, info: PrInfo | null, branch: string): string =>
  info?.title ?? work.story?.title ?? work.local?.title ?? work.title ?? branch;

async function learnedWorkCard(
  ctx: BuildContext,
  work: Work & { repo: string },
  { info, branch }: { info: PrInfo | null; branch: string },
  cwds: string[],
): Promise<LearnedCard> {
  const pr = info ? work.number : null;
  const story = storyIdOf(work);
  return {
    kind: 'work',
    source: sourceOf(pr, story),
    title: titleOf(work, info, branch),
    repo: work.repo,
    branch,
    worktree: await worktreeOn(ctx, cwds, branch),
    pr,
    asked: pr ? null : (work.number ?? null),
    story,
    recorded: recordedOf(work) ?? null,
    session: work.sessions[0]?.card.id ?? null,
  };
}

export async function learnWork(
  ctx: BuildContext,
  work: Work & { repo: string },
  learning: Learning,
  out: LearnedCards,
): Promise<void> {
  const facts = prFactsOf(ctx, work, learning.stored);
  if (!noteAndKeeps(work, facts, out)) {
    return;
  }
  const { info, branch } = facts;
  if (!branch || NON_WORK_BRANCHES.has(branch)) {
    return;
  }
  if (isStoredWork(ctx, work, facts, learning)) {
    out.cards.push(
      await learnedWorkCard(ctx, work, { info, branch }, learning.cwdsOf.get(work.key) ?? []),
    );
  }
}
