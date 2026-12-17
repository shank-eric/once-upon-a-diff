/** Places the agents the board shows: on the card a run names, on the card it joins, or on a card of its own. */
import { finishedColumn, finishedSummary, landedFor, type PendingReview } from '../agent-home.ts';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { coveringRun, runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { lastActivity, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { readFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import type {
  BoardAgent,
  BoardAgentEditor,
  BoardCard,
  BoardColumn,
} from '@once-upon-a-diff/contracts/types';
import { isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { agentOf, isFinished } from './agents.ts';
import { pendingReviews, shownAgents } from './agent-shown.ts';
import { agentCard, agentColumn, parentOf, type EditorView } from './agent-card.ts';
import { joinExistingCard, type Landing } from './agent-join.ts';
import { NO_HOMES, type Homes } from './homes.ts';
import type { BuildContext, PinnedVoice } from './types.ts';

/** What the agents are placed against. */
export interface AgentFacts {
  agents: LedgerAgent[];
  /** the voice session, pinned above the columns, whose agents keep a card of their own */
  pin: PinnedVoice | null;
  /** the editors' sessions, on no card: the parent of an agent launched from one */
  editorViews?: EditorView[];
  /** the agents (agentKey) whose run names a card: they have no card of their own, the card shows them */
  held?: Set<string>;
  /** the backlog's items, which an agent's registered `card` points into */
  items?: BacklogItem[];
  /** every stored card (`items` is the listed ones): a run on a stored card nobody listed has that card's agent card */
  stored?: BacklogItem[];
  /** the editor that controls an agent, when one does (editors.ts) */
  editorOf?: (agent: LedgerAgent) => BoardAgentEditor | null;
  /** what the worktree scanner has (memory only): whether a finished author's branch is merged (pendingReview) */
  trees?: WorktreeFacts[];
  /** where each stored card is shown (homes.ts): an agent card of an implicit card rides on its home */
  homes?: Homes;
}

/** A pending commit whose branch moved, marked `outside` when none of the agent's card's runs accounts for the tip (`coveringRun`). */
function withOutside(
  pending: PendingReview | null,
  agent: LedgerAgent,
  agents: LedgerAgent[],
  nowMs: number,
): PendingReview | null {
  if (!pending?.working || !agent.repo) {
    return pending;
  }
  const covered = coveringRun(
    agent.card ? runsOf({ id: agent.card }, agents) : [],
    pending.tip,
    nowMs,
  );
  return covered ? pending : { ...pending, outside: true };
}

interface Staying {
  active: Date | null;
  item: BacklogItem | undefined;
  pending: PendingReview | null;
  finishedIn: BoardColumn | null;
  clearsAt: Date | null;
}

/**
 * Where a shown agent stands in its column and when its card clears, or null when it has no card: a finished agent is gone
 * once its card's Finish cleared it and it has done nothing since, and a finished agent's own card is in its column for a
 * while (until `clearsAt`, or with no timer while a commit waits on you).
 */
function staying(
  ctx: BuildContext,
  agent: LedgerAgent,
  agents: LedgerAgent[],
  facts: {
    items: BacklogItem[];
    cleared: Map<string, number>;
    pending: PendingReview | null;
  },
): Staying | null {
  const active = lastActivity(agent);
  if (wasCleared(agent, active, facts.cleared)) {
    return null;
  }
  const item = agent.card ? facts.items.find((one) => one.id === agent.card) : undefined;
  const pending = withOutside(facts.pending, agent, agents, ctx.nowMs);
  const finishedIn = isFinished(agent)
    ? finishedColumn(agent, landedFor(agent, item), pending)
    : null;
  const clearsAt = clearsAtOf(ctx, agent, active, finishedIn);
  if (isFinished(agent) && !clearsAt && !waitsOnYouIn(finishedIn)) {
    return null;
  }
  return { active, item, pending, finishedIn, clearsAt };
}

/** How long a finished agent's card stays: an author that failed or made nothing sits for `doneHours` instead. */
function staysFor(ctx: BuildContext, agent: LedgerAgent, finishedIn: BoardColumn | null): number {
  const waitMs = ctx.settings.finishedWaitMinutes * 60 * 1000;
  const madeNothing = !agent.result || Object.keys(agent.result).length === 0;
  const longer = finishedIn === 'error' || (finishedIn === 'done' && madeNothing);
  return agent.kind === 'author' && longer
    ? Math.max(waitMs, ctx.settings.doneHours * 3600 * 1000)
    : waitMs;
}

/**
 * A commit waiting on you (Ready for your review, Ready to ship, PR open) has no timer: it stays until Finish clears it,
 * the branch merges or moves on.
 */
function waitsOnYouIn(finishedIn: BoardColumn | null): boolean {
  return (
    finishedIn === 'ready' ||
    finishedIn === 'working' ||
    finishedIn === 'ship' ||
    finishedIn === 'pr_open'
  );
}

function wasCleared(
  agent: LedgerAgent,
  active: Date | null,
  cleared: Map<string, number>,
): boolean {
  const clearedAt = isFinished(agent) ? cleared.get(agentKey(agent)) : undefined;
  return clearedAt !== undefined && !!active && active.getTime() <= clearedAt;
}

function clearsAtOf(
  ctx: BuildContext,
  agent: LedgerAgent,
  active: Date | null,
  finishedIn: BoardColumn | null,
): Date | null {
  if (waitsOnYouIn(finishedIn) || !isFinished(agent) || !active) {
    return null;
  }
  const until = active.getTime() + staysFor(ctx, agent, finishedIn);
  return until > ctx.nowMs ? new Date(until) : null;
}

/** Each card's sessions by the first 8 characters of their id: the parent an agent's `sid` finds. */
function cardsBySession(cards: BoardCard[]): Map<string, BoardCard> {
  const bySid = new Map<string, BoardCard>();
  for (const card of cards) {
    for (const session of card.sessions) {
      const sid = session.id.slice(0, 8);
      bySid.set(sid, bySid.get(sid) || card);
    }
  }
  return bySid;
}

function withDefaults({
  agents,
  pin,
  editorViews = [],
  held = new Set(),
  items = [],
  stored = items,
  editorOf = () => null,
  trees = [],
  homes = NO_HOMES,
}: AgentFacts): Required<AgentFacts> {
  return { agents, pin, editorViews, held, items, stored, editorOf, trees, homes };
}

function agentViewOf(
  ctx: BuildContext,
  agent: LedgerAgent,
  stay: Staying,
  editor: BoardAgentEditor | null,
): BoardAgent {
  const view = agentOf(agent, ctx.nowMs, stay.clearsAt, editor);
  if (isFinished(agent)) {
    view.summary = finishedSummary(agent, stay.item, stay.pending);
  }
  return view;
}

function implicitCardOf(agent: LedgerAgent, stored: BacklogItem[]): BacklogItem | null {
  const kept = agent.card ? stored.find((one) => one.id === agent.card) : undefined;
  return kept && !isListed(kept) ? kept : null;
}

/**
 * Places the agents the board shows (running, at a gate, waiting, or finished within the last few hours), except the held
 * ones: an agent whose run names a card is shown on that card (phase/index.ts), never here. An implicit card with a home, or a recorded
 * attach that names a work card, is added to that card's `agents` (which changes the card given). The rest get a card of their own, on their own lane while they run, wait or sit at a gate: these are returned,
 * to go after the others. A finished agent (done, failed or stopped) gets a card of its own for
 * `finishedWaitMinutes` after its last event, with its outcome, its notes path
 * and its parent session, until the card's Finish clears it: in Done when it made something (a finish
 * event's commit, PR, branch or card), in Research when a research run finished
 * with no result, in Error when it failed, in Done when it was stopped or is an author that made nothing (finishedColumn; a done
 * agent whose registered card landed made something). An author whose commit is on a branch that is not merged is
 * in Ready for your review (not pushed), Ready to ship (pushed, GitHub says no PR) or PR open (an open PR) (pendingReview,
 * pendingColumn; Working instead of Ready when its branch has since moved past the commit with a later commit or an amend,
 * unless another run's finished commit is the tip), and stays there with no timer until Finish clears it, the branch merges,
 * moves on or loses its worktree, or a week has passed (the time a Finish is kept). Its `summary` says what it did and why it is done. An
 * author's card in Error, or in Done with no result, stays `doneHours` (an hour), not `finishedWaitMinutes`. A later event brings the card back, with a fresh timer.
 */
export function placeAgents(ctx: BuildContext, cards: BoardCard[], input: AgentFacts): BoardCard[] {
  const { agents, pin, editorViews, held, items, stored, editorOf, trees, homes } =
    withDefaults(input);
  // read here, late in the build, so a Finish clicked while the build runs is seen (not in loadInputs: a step-3 input)
  const cleared = readFinished(ctx.home);
  const added: BoardCard[] = [];
  // the first agent card of each agent card (a stored `source: agent` card, ADR-29): its other runs (a critic of the work) are views on it
  const heads: Landing['heads'] = new Map();
  const cardsBySid = cardsBySession(cards);
  const pendingOf = pendingReviews(ctx, agents, trees);
  for (const agent of shownAgents(ctx, agents, { held, stored, pendingOf })) {
    const stay = staying(ctx, agent, agents, {
      items,
      cleared,
      pending: pendingOf.get(agent) ?? null,
    });
    if (!stay) {
      continue;
    }
    const { active, pending, finishedIn } = stay;
    const view = agentViewOf(ctx, agent, stay, editorOf(agent));
    const column = agentColumn(ctx, agent, finishedIn, trees);
    const implicit = implicitCardOf(agent, stored);
    // a run on a stored card nobody listed that already has its agent card goes on that card, not on a card of its own
    if (joinExistingCard({ heads, cards, homes }, { agent, view, column, implicit })) {
      continue;
    }
    const parent = parentOf(agent, cardsBySid, pin, editorViews);
    const placed = agentCard({ agent, view, column, parent, active, finishedIn, pending });
    if (implicit) {
      heads.set(implicit.id, { card: placed, agent, stale: view.stale });
    }
    added.push(placed);
  }
  return added;
}
