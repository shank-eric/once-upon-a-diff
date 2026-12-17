/*
 * What `planSettle` reads for each card: the runs that name it, GitHub's cached or asked answer for its PR, the landed card it duplicates
 * and git's word on its branch (settle-sweep.ts puts them in the rules' facts).
 */
import type { GithubAnswers } from '@once-upon-a-diff/adapters/stores/github-answers';
import type { MergedCheck } from '@once-upon-a-diff/adapters/host-types';
import { branchKey, prKey, repoKey } from '@once-upon-a-diff/terms/ids';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import {
  closedAtMs,
  isDropped,
  isLanded,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BranchFact, PrEnd } from '@once-upon-a-diff/state/queues/backlog/settle';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { BranchVerdict } from './branch-settled.ts';

export const runsNaming = (agents: LedgerAgent[]): Map<string, LedgerAgent[]> => {
  const byCard = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap((one) => [...(one.earlier ?? []), one])) {
    for (const card of new Set([run.card, run.result?.card])) {
      if (card) {
        byCard.set(card, [...(byCard.get(card) ?? []), run]);
      }
    }
  }
  return byCard;
};

function endOfPr(pr: { state: 'open' | 'merged' | 'closed'; merged_at?: string | null }): PrEnd {
  if (pr.state === 'merged') {
    return { state: 'merged', at: pr.merged_at ?? null };
  }
  return pr.state === 'closed' ? { state: 'closed', at: null } : { state: 'open' };
}

/** What GitHub's last answer says of the card's PR: for the PR itself, else for its branch's PR when that is the card's. */
export function cachedPrEnd(item: BacklogItem, answers: GithubAnswers): PrEnd | null {
  if (!item.repo || !item.pr) {
    return null;
  }
  const info = answers.prs[prKey(item.repo, item.pr)]?.info;
  if (info) {
    return endOfPr(info);
  }
  const branch = item.branch ? answers.branches[branchKey(item.repo, item.branch)]?.pr : null;
  return branch?.number === item.pr ? endOfPr(branch) : null;
}

/**
 * One live ask per card with a PR the cache does not show open: the PR its branch has, when that is the card's. The cache has no base
 * branch and no close time, so a merged or closed answer counts only from the ask (MergeLander's check: merged into the default branch).
 */
export async function askedPrEnds(
  items: BacklogItem[],
  answers: GithubAnswers,
  check: MergedCheck,
): Promise<Map<string, PrEnd>> {
  const asked = new Map<string, PrEnd>();
  for (const item of items) {
    if (!item.pr || !item.repo || !item.branch || cachedPrEnd(item, answers)?.state === 'open') {
      continue;
    }
    const answer = await check(item.repo, item.branch).catch(() => null);
    if (answer?.number === item.pr) {
      asked.set(
        item.id,
        'closed_at' in answer
          ? { state: 'closed', at: answer.closed_at }
          : { state: 'merged', at: answer.merged_at },
      );
    }
  }
  return asked;
}

/** The card's PR end: an open one from the cache, else GitHub's answer, else a closed one the cache holds (no time: offered). A cached merge is never enough. */
export function prEndOf(
  item: BacklogItem,
  answers: GithubAnswers,
  asked: Map<string, PrEnd>,
): PrEnd | null {
  const cached = cachedPrEnd(item, answers);
  if (cached?.state === 'open') {
    return cached;
  }
  return asked.get(item.id) ?? (cached?.state === 'closed' ? cached : null);
}

const twinKey = (item: BacklogItem) => `${repoKey(item.repo)}|${item.story}|${item.branch}`;

/** The card of the same repo, branch and story that landed before `item` was made, if any. */
export function landedTwins(items: BacklogItem[]): (item: BacklogItem) => string | null {
  const landed = new Map<string, BacklogItem[]>();
  for (const one of items.filter((card) => card.story && isLanded(card) && !isDropped(card))) {
    landed.set(twinKey(one), [...(landed.get(twinKey(one)) ?? []), one]);
  }
  return (item) =>
    landed
      .get(twinKey(item))
      ?.find((one) => one.id !== item.id && closedAtMs(one) <= Date.parse(item.added_at))?.id ??
    null;
}

export interface OriginAnswer {
  names?: Set<string>;
  failed?: string;
}

const LOCAL_FACTS = {
  unknown: { state: 'unknown', why: "its repo's checkout is not known" },
  live: { state: 'live', why: 'its branch is live and not merged' },
  merged: { state: 'settled', why: 'its branch is merged into the default branch' },
} as const satisfies Record<string, BranchFact>;

/** A branch gone from the local refs is settled only when origin, asked now, does not have it either. */
function goneFact(branch: string | null, origin: OriginAnswer): BranchFact {
  if (origin.failed !== undefined) {
    return { state: 'unknown', why: `origin could not be asked (${origin.failed})` };
  }
  return origin.names?.has(branch ?? '')
    ? { state: 'live', why: 'its branch is gone locally but origin has it' }
    : { state: 'settled', why: 'its branch is gone from git and origin' };
}

/** The branch's fact for C3: git's verdict, and origin's word for a branch gone locally. */
export function branchFact(
  verdict: BranchVerdict,
  item: BacklogItem,
  origin: OriginAnswer,
  answers: GithubAnswers,
): BranchFact {
  const pr = hasRepoAndBranch(item)
    ? answers.branches[branchKey(item.repo, item.branch)]?.pr
    : null;
  if (pr?.state === 'open') {
    return { state: 'live', why: 'its branch has an open PR' };
  }
  return verdict === 'unknown' || verdict === 'live' || verdict === 'merged'
    ? LOCAL_FACTS[verdict]
    : goneFact(item.branch, origin);
}
