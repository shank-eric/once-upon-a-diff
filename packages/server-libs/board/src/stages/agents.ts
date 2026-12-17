/**
 * The background agents on the board: an agent's view, and the views on a card. An agent whose run names a card is on that card
 * (ADR-25); every other agent is a card of its own, on its own lane (place-agents.ts).
 */
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import {
  agentsOnCard,
  cardPhase,
  isBuilt,
  isDeadQuestion,
  isSupersededRun,
  runsOf,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isEndState } from '@once-upon-a-diff/contracts/files/agent-states';
import { isSilentPast } from '@once-upon-a-diff/terms/run-windows';
import {
  STALE_MS,
  isTestingHelper,
  runIsStale,
  runIsWorking,
  runIsWorkingLive,
} from '@once-upon-a-diff/state/records/agents/events';
import {
  gateOf,
  isAcked,
  isStoryteller,
  lastActivity,
  type LedgerAgent,
} from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardAgent, BoardAgentEditor, BoardStatus } from '@once-upon-a-diff/contracts/types';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/cards/state';

/** The lane for an agent whose session is gone and that names no lane. */
export const NO_PARENT = 'No live session';

/** A waiting or review agent whose last event is this old is left behind, as the iTerm hook does: no board card, no count. */
export function forgotten(agent: LedgerAgent, nowMs: number): boolean {
  const since = lastActivity(agent);
  return !!since && isSilentPast(since.getTime(), nowMs, STALE_MS);
}

const AGENT_STATUS: Record<LedgerAgent['state'], BoardStatus> = {
  running: 'working',
  waiting: 'waiting',
  plan: 'working',
  fixing: 'working',
  done: 'done',
  failed: 'error',
  stopped: 'done',
};

/** An agent that has finished for good: no more work to do, with or without a result to read. */
export const isFinished = (agent: Pick<LedgerAgent, 'state'>): boolean => isEndState(agent.state);

/**
 * Still open (running, or at a gate) with no sign of life for longer than it may be silent: left behind, holding nothing.
 * Its last sign of life is its latest event, a beat included.
 */
function isStale(agent: LedgerAgent, now: number): boolean {
  return runIsWorking(agent) && runIsStale(agent, now);
}

/** Open (running, or at a gate) and not stale: work going on now. The one test the agent's own row and a session's launched agents share. */
export function isRunning(agent: LedgerAgent, now: number): boolean {
  return runIsWorkingLive(agent, now);
}

const isoOf = (date: Date | null | undefined): string | null => date?.toISOString() ?? null;

const heldCommitOf = (agent: LedgerAgent): { held_commit?: string } =>
  agent.state === 'waiting' && agent.heldCommit ? { held_commit: agent.heldCommit } : {};

// a storyteller that went quiet for an hour is dead and holds nothing (the sweep never closes it)
const gateFor = (agent: LedgerAgent, stale: boolean): ReturnType<typeof gateOf> =>
  stale && isStoryteller(agent) ? null : gateOf(agent);

export function agentOf(
  agent: LedgerAgent,
  now: number,
  clearsAt: Date | null = null,
  editor: BoardAgentEditor | null = null,
): BoardAgent {
  const stale = isStale(agent, now);
  return {
    key: agentKey(agent),
    sid: agent.sid,
    name: agent.name,
    kind: agent.kind ?? null,
    editor,
    state: agent.state,
    review: !!agent.review,
    status: AGENT_STATUS[agent.state],
    task: agent.task,
    model: agent.modelName,
    started_at: isoOf(agent.started),
    ended_at: isoOf(agent.ended),
    outcome: agent.outcome,
    ...heldCommitOf(agent),
    stale,
    beat: agent.beat ?? null,
    gate: gateFor(agent, stale),
    notes: agent.notes ?? null,
    clears_at: isoOf(clearsAt),
    summary: null,
  };
}

/** An agent as its card shows it: a helper silent for an hour on a built card is stale; one testing it, with no earlier phase row holding it (row 3c), holds it in Agent checks. */
function cardView(
  agent: LedgerAgent,
  card: { built: boolean; testing: boolean },
  nowMs: number,
  editor: BoardAgentEditor | null,
): BoardAgent {
  const view = agentOf(agent, nowMs, null, editor);
  if (!card.built || agent.kind !== 'helper' || !runIsWorking(agent)) {
    return view;
  }
  const live = isTestingHelper(agent, nowMs);
  return {
    ...view,
    stale: !live,
    gate: live && card.testing ? { kind: 'test', findings: null } : null,
  };
}

/**
 * The views of the agents on each card, by the id of the card: what the card shows in place of agent cards of its own
 * (backlog.ts's backlogCards). A card named by runs (`card` on an agent's start) shows each of those agents, its latest run
 * on the card, critics and fix rounds included.
 */
export function runViews(
  items: BacklogItem[],
  agents: LedgerAgent[],
  nowMs: number,
  editorOf: (agent: LedgerAgent) => BoardAgentEditor | null = () => null,
): Map<string, BoardAgent[]> {
  const views = new Map<string, BoardAgent[]>();
  for (const item of items) {
    if (isDropped(item)) {
      continue;
    }
    // the agents whose runs name the card
    // an acknowledged failed run is dismissed: it is no line on the card (the card's "tried" chip still names it, as stopped)
    // a question a later run of its kind has outlived, or a storyteller's whose session is dead, is no line on the card either:
    // it would hold the card in Waiting
    const runs = runsOf(item, agents);
    const found = agentsOnCard(item, agents).filter(
      (agent) => !isAcked(agent) && !isSupersededRun(agent, runs) && !isDeadQuestion(agent, nowMs),
    );
    if (found.length) {
      const card = {
        built: isBuilt(item, runs),
        testing: cardPhase(item, runs, nowMs)?.row === '3c',
      };
      views.set(
        item.id,
        found.map((agent) => cardView(agent, card, nowMs, editorOf(agent))),
      );
    }
  }
  return views;
}
