/**
 * What the board knows of an agent that is not on a card: the column of a finished one, its summary, and whether a finished
 * author's commit waits on your review. Decided only by the fields the agent registered (`once-upon agent start`: repo, branch,
 * card, and the branch and PR its finish event reports), never by its task, name or outcome. An agent whose run names a card
 * (`agent start --card`, ADR-25) is shown on that card (state/src/queues/backlog/phase/index.ts) and never reaches here.
 */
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

/**
 * The column of a finished agent that is not inside a card. No text is read: not the outcome, not the task, only what it
 * registered. In order:
 *
 *   failed                                    Error (stages/agents.ts)
 *   a critic                                  Done: its findings are in the story and the review file
 *   registered, done, its card landed         Done: the card it registered (--card) landed during this run (landedFor),
 *                                             though its finish named no commit (a launcher closing it after the deploy)
 *   registered, done, pending review          An author's commit on a branch that is not merged (pendingReview), with or
 *                                             without a card, story or critic: with an open PR, PR open; pushed with no PR,
 *                                             Ready to ship; not pushed, Ready for your review, or Working when its
 *                                             branch moved past the commit (pendingColumn)
 *   registered, done, left uncommitted        Ready for your review: an author's worktree had changes and no commit when it
 *                                             finished (recorded once at the finish, never checked live)
 *   registered, finished with a result        Done: a commit, PR, branch or card (given with --commit, --pr, --branch or
 *                                             --card, or recorded from the registered branch moving, registry.ts). A
 *                                             stopped run made nothing to point at, whatever it recorded
 *   registered, no result, kind research      Research: done or stopped, it asks nothing and lost nothing
 *   registered, done, no result, kind helper  Done: a deploy, plan check or lookup did its job and asks nothing (a standing
 *                                             helper has no card at all, stages/helpers.ts; a plain one does)
 *   registered, no result, any other kind     Done: an author that made nothing, or a run of no known kind, asks nothing
 *   registered, stopped, any kind but research  Done: nothing to answer (Waiting is only an agent in state waiting)
 */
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

/**
 * Whether an agent's registered card landed for this run: it has landed, is not dropped (a drop keeps the landing, and
 * dropped stays dropped), and landed at or after the run started (an earlier landing is an earlier run's).
 */
export function landedFor(
  agent: Pick<LedgerAgent, 'started'>,
  item: Pick<BacklogItem, 'state' | 'landed_at'> | undefined,
): boolean {
  if (!item || !isLanded(item) || isDropped(item) || !agent.started) {
    return false;
  }
  return (shippedAt(item, undefined, NaN) ?? NaN) >= agent.started.getTime();
}

/**
 * A finished agent's own card in brief. `did` is its card's title, else its task, and null when that is only the
 * agent's name (its card's title). `why` is the first that fits, from its fields only (no outcome text): failed, stopped,
 * a critic's findings, its card's landing for this run (landedFor; not for a research run), its result's commit (with ", not
 * pushed" or ", no PR" when it waits on your review: pendingReview), PR or branch, a research run, an author's miss, done.
 */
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
