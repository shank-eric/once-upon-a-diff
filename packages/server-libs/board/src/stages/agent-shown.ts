import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { pendingReview, leftUncommitted, type PendingReview } from '../agent-home.ts';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { runIsWorking } from '@once-upon-a-diff/state/records/agents/events';
import {
  isAcked,
  isStoryteller,
  lastActivity,
  type LedgerAgent,
} from '@once-upon-a-diff/state/records/agents/ledger';
import { KEEP_MS } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { forgotten, isFinished } from './agents.ts';
import type { BuildContext } from './types.ts';

/**
 * A failed helper run that a retry replaced: another run of the same session started with `--replaces <this run's name>` and
 * finished done (a deploy that failed, then the deploy that worked). It is not news, so it has no card. Only the link the retry
 * registered is read, never the task or outcome text, the repo or the order of the runs. A failed run nobody replaced stays in
 * Waiting until its `finishedWaitMinutes` pass, as any finished run does.
 */
function replacedByRetry(agent: LedgerAgent, all: LedgerAgent[]): boolean {
  return (
    agent.state === 'failed' &&
    agent.kind === 'helper' &&
    all.some(
      (other) => other.state === 'done' && other.sid === agent.sid && other.replaces === agent.name,
    )
  );
}

/** A finished run of a stored card that was dropped: the card is gone from the board, the run stays in the ledger. */
const droppedCard = (agent: LedgerAgent, items: BacklogItem[]): boolean =>
  isFinished(agent) &&
  !!agent.card &&
  items.some((item) => item.id === agent.card && isDropped(item));

const isAuthorOn = (other: LedgerAgent, repo: string, branch: string): boolean =>
  other.kind === 'author' &&
  !!other.repo &&
  sameRepo(other.repo, repo) &&
  (other.result?.branch ?? other.branch) === branch;

const isTipOf = (other: LedgerAgent, tip: string): boolean => {
  const commit = other.result?.commit;
  return (commit?.length ?? 0) >= 7 && tip.startsWith(commit?.toLowerCase() ?? '');
};

/** A finished author's commit waiting on your review (read from what the scanner and GitHub already said; asks nothing). */
export function pendingReviews(
  ctx: BuildContext,
  agents: LedgerAgent[],
  trees: WorktreeFacts[],
): Map<LedgerAgent, PendingReview | null> {
  const { nowMs } = ctx;
  return new Map(
    agents.map((agent) => [
      agent,
      pendingReview({
        agent,
        trees,
        branchPr: (repo, branch) => ctx.facts.review.branchPr(repo, branch),
        nowMs,
        // the PR number an author typed at finish counts once GitHub has answered for it (asked only for a finished
        // author's commit that passed pendingReview's other checks)
        prInfo: (repo, number) => {
          ctx.facts.review.kickInfo(repo, number, nowMs);
          return ctx.facts.review.info(repo, number);
        },
        moved: {
          tipOf: (repo, ref) => ctx.facts.looks.tipOf(repo, ref),
          movedPast: (path, commit, tip, base) =>
            ctx.facts.looks.movedPast(path, commit, tip, base),
          carried: (repo, branch, tip) =>
            agents.some((other) => isAuthorOn(other, repo, branch) && isTipOf(other, tip)),
        },
      }),
    ]),
  );
}

const isKeptUncommitted = (agent: LedgerAgent, nowMs: number): boolean =>
  leftUncommitted(agent) && nowMs - (lastActivity(agent)?.getTime() ?? 0) < KEEP_MS;

const endedWithinKeep = (ctx: BuildContext, agent: LedgerAgent): boolean => {
  const waitMs = ctx.settings.finishedWaitMinutes * 60 * 1000;
  return (
    (agent.ended?.getTime() ?? 0) >=
    ctx.nowMs - Math.max(ctx.settings.doneHours * 3600 * 1000, waitMs)
  );
};

/** Whether an agent is still worth a card: running, at a gate, waiting, or finished recently enough. */
function isShown(
  ctx: BuildContext,
  agent: LedgerAgent,
  pending: PendingReview | null | undefined,
): boolean {
  const { nowMs } = ctx;
  if (runIsWorking(agent) || !!pending) {
    return true;
  }
  if (isKeptUncommitted(agent, nowMs)) {
    return true;
  }
  if (agent.state === 'waiting' && !forgotten(agent, nowMs)) {
    return true;
  }
  return endedWithinKeep(ctx, agent);
}

/**
 * A storyteller still open (parked for your review, or running) on a PR that GitHub says merged: there is nothing left to
 * review, and a merged PR is never learned as a card (so the run has none to join), so the run is left off the board.
 * Asked only for a storyteller that names its PR (`--pr`); an answer GitHub has not given yet leaves it shown.
 */
function storyOnMergedPr(ctx: BuildContext, agent: LedgerAgent): boolean {
  if (!isStoryteller(agent) || isFinished(agent) || !agent.repo || !agent.pr) {
    return false;
  }
  ctx.facts.review.kickInfo(agent.repo, agent.pr, ctx.nowMs);
  return isShipped({ pr: ctx.facts.review.info(agent.repo, agent.pr) });
}

/** The agents the board shows, minus the held ones, a retried run's predecessors, acked runs, dropped cards and stories of merged PRs. */
export function shownAgents(
  ctx: BuildContext,
  agents: LedgerAgent[],
  {
    held,
    stored,
    pendingOf,
  }: {
    held: Set<string>;
    stored: BacklogItem[];
    pendingOf: Map<LedgerAgent, PendingReview | null>;
  },
): LedgerAgent[] {
  return agents.filter(
    (agent) =>
      !held.has(agentKey(agent)) &&
      !replacedByRetry(agent, agents) &&
      !isAcked(agent) &&
      !droppedCard(agent, stored) &&
      isShown(ctx, agent, pendingOf.get(agent)) &&
      !storyOnMergedPr(ctx, agent),
  );
}
