/** Decided only by the fields an agent registered, never by its task, name or outcome. */
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isCritic, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { shortSha, plural } from '@once-upon-a-diff/terms/text';
import { isDropped, isLanded, shippedAt } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { pendingColumn, type PendingReview } from './pending-review.ts';

export { pendingColumn, pendingReview } from './pending-review.ts';
export type { MovedLookup, PendingReview, PendingReviewOptions } from './pending-review.ts';

/** An author that finished done with no commit and changes left in its worktree (`agent finish` recorded it once). */
export function leftUncommitted(
  agent: Pick<LedgerAgent, 'state'> & Partial<Pick<LedgerAgent, 'kind' | 'result' | 'uncommitted'>>,
): boolean {
  return (
    agent.uncommitted === true &&
    agent.state === 'done' &&
    agent.kind === 'author' &&
    !agent.result?.commit
  );
}

const isLandedDone = (agent: Pick<LedgerAgent, 'state' | 'kind'>, landed: boolean): boolean =>
  agent.state === 'done' && landed && agent.kind !== 'research';

/** A run that did not stop and recorded a commit, PR, branch or card. */
const hasResult = (
  agent: Pick<LedgerAgent, 'state'> & Partial<Pick<LedgerAgent, 'result'>>,
): boolean => agent.state !== 'stopped' && !!agent.result && Object.keys(agent.result).length > 0;

/** The column a finished agent's card lands in. */
export type AgentHomeStage =
  'done' | 'research' | 'error' | 'ready' | 'working' | 'ship' | 'pr_open';

export function finishedColumn(
  agent: Pick<LedgerAgent, 'name' | 'state'> &
    Partial<Pick<LedgerAgent, 'kind' | 'result' | 'uncommitted'>>,
  landed = false,
  pending: PendingReview | null = null,
): AgentHomeStage {
  if (agent.state === 'failed') {
    return 'error';
  }
  if (isCritic(agent)) {
    return 'done';
  }
  // a landing is checked first: a landed card is done whatever its branch says
  if (isLandedDone(agent, landed)) {
    return 'done';
  }
  if (pending) {
    return pendingColumn(pending);
  }
  // an author that finished done with changes left in its worktree and no commit: no push state, so always for your review
  if (leftUncommitted(agent)) {
    return 'ready';
  }
  if (hasResult(agent)) {
    return 'done';
  }
  if (agent.kind === 'research') {
    return 'research';
  }
  // nothing to point at and nothing to answer: Waiting is only an agent in state waiting, and a failure is Error
  return 'done';
}

/** A drop keeps the landing, so dropped is checked too. */
export function landedFor(
  agent: Pick<LedgerAgent, 'started'>,
  item: Pick<BacklogItem, 'state' | 'landed_at'> | undefined,
): boolean {
  if (!item || !isLanded(item) || isDropped(item) || !agent.started) {
    return false;
  }
  return (shippedAt(item, undefined, NaN) ?? NaN) >= agent.started.getTime();
}

export function finishedSummary(
  agent: Pick<LedgerAgent, 'name' | 'state' | 'task' | 'started'> &
    Partial<Pick<LedgerAgent, 'kind' | 'result' | 'findings' | 'uncommitted'>>,
  item: Pick<BacklogItem, 'title' | 'state' | 'landed_at' | 'landed_sha'> | undefined,
  pending: PendingReview | null = null,
): { did: string | null; why: string } {
  const text = (item?.title || agent.task || '').trim();
  const landed = landedFor(agent, item) ? { sha: item?.landed_sha ?? null } : null;
  return { did: text && text !== agent.name ? text : null, why: whyDone(agent, landed, pending) };
}

type WhyAgent = Pick<LedgerAgent, 'name' | 'state'> &
  Partial<Pick<LedgerAgent, 'kind' | 'result' | 'findings' | 'uncommitted'>>;

function criticWhy(findings: number | undefined | null): string {
  if (typeof findings !== 'number') {
    return 'critic done';
  }
  return findings === 0 ? 'critic clean' : plural(findings, 'finding');
}

function committedWhy(commit: string, pending: PendingReview | null): string {
  const committed = `committed ${shortSha(commit)}`;
  if (!pending) {
    return committed;
  }
  let state = pending.pushed ? 'no PR' : 'not pushed';
  if (pending.working) {
    state = pending.outside ? 'changed outside a run' : 'branch moved on';
  }
  return `${committed}, ${pending.pr === 'open' ? 'PR open' : state}`;
}

function noCommitWhy(agent: WhyAgent): string {
  const result = agent.result ?? {};
  if (result.pr) {
    return `PR #${result.pr}`;
  }
  if (result.branch) {
    return `on ${result.branch}`;
  }
  if (agent.kind === 'research') {
    return 'research done';
  }
  return agent.kind === 'author' ? 'made nothing to point at' : 'done';
}

function whyDone(
  agent: WhyAgent,
  landed: { sha: string | null } | null,
  pending: PendingReview | null,
): string {
  if (agent.state === 'failed' || agent.state === 'stopped') {
    return agent.state;
  }
  if (isCritic(agent)) {
    return criticWhy(agent.findings);
  }
  if (landed && agent.kind !== 'research') {
    return landed.sha ? `landed ${shortSha(landed.sha)}` : 'landed';
  }
  if (leftUncommitted(agent)) {
    return 'left uncommitted changes';
  }
  const commit = agent.result?.commit;
  return commit ? committedWhy(commit, pending) : noCommitWhy(agent);
}
