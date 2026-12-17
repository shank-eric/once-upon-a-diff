import { agentId } from '@once-upon-a-diff/terms/ids';
import { lastActivity } from '@once-upon-a-diff/state/records/agents/ledger';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { finishRun } from '@once-upon-a-diff/core/features/runs/service';
import { markFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { isFinished } from './stages/agents.ts';
import { endDeadRuns } from './stages/dead-runs.ts';

type Agent = ReturnType<typeof readAgents>['agents'][number];

export interface FinishContext {
  home: string;
  backlog: BacklogStore;
  liveness: SubagentLiveness;
  now(): Date;
  invalidate(): void;
}

/**
 * Why Finish was refused, for the alert the page shows (it has no CLI beside it). A waiting critic of a card has no
 * findings count to record, and the board will not invent one: a null count reads as a pass.
 */
function finishRefusal(agent: { name: string }, err: Error): string {
  return /findings count/.test(err.message)
    ? `${agent.name} is a critic on a card and has no findings count, so finishing it would read as a pass: run \`once-upon agent finish ${agent.name} --findings N\` (N is 0 if it found none)`
    : err.message;
}

function agentToFinish(ctx: FinishContext, sid: string, name: string, now: Date) {
  // the agents as the board shows them: a run the liveness rule shows dead is finished here too (the last build's answer)
  const agents = endDeadRuns(readAgents(ctx.home).agents, ctx.liveness.lastAnswer(), now.getTime());
  const agent = agents.find((one) => one.sid === sid && one.name === name);
  if (!agent) {
    throw new BoardError(404, 'no registered agent with that sid and name');
  }
  if (agent.review) {
    throw new BoardError(409, 'that agent is parked on your story review: approve the story');
  }
  return { agent, agents };
}

function finishOpenRun(ctx: FinishContext, agent: Agent, now: Date) {
  try {
    // the ledger line only: the board has never written a progress line. A carded critic still needs its findings count
    finishRun(
      ctx.home,
      agent.name,
      { sid: agent.sid, outcome: 'finished from the board', by: 'board', at: now },
      { mirror: 'ledger' },
    );
  } catch (err) {
    throw new BoardError(409, finishRefusal(agent, err as Error));
  }
}

function markFinishedAtLeast(ctx: FinishContext, agent: Agent, now: Date): void {
  const latest = lastActivity(agent)?.getTime() ?? 0;
  markFinished(ctx.home, agentId(agent.sid, agent.name), Math.max(now.getTime(), latest));
}

function finishCardsOtherRuns(ctx: FinishContext, agent: Agent, agents: Agent[], now: Date): void {
  const own = agent.card ? ctx.backlog.items().find((one) => one.id === agent.card) : undefined;
  if (!own || isListed(own)) {
    return;
  }
  for (const other of agents) {
    if (other !== agent && other.card === agent.card && isFinished(other)) {
      markFinishedAtLeast(ctx, other, now);
    }
  }
}

export function finishAgent(ctx: FinishContext, sid: string, name: string): { ledger: boolean } {
  const now = ctx.now();
  const { agent, agents } = agentToFinish(ctx, sid, name, now);
  const open = agent.state === 'waiting';
  if (!open && !isFinished(agent)) {
    throw new BoardError(409, 'that agent is still working');
  }
  // closed by an event, which writes its own ledger line when the settings name a ledger
  if (open) {
    finishOpenRun(ctx, agent, now);
  }
  // the click counts as at least the agent's latest line, which may be ahead of this clock (a wrong zone, a typo), so the card goes either way
  markFinishedAtLeast(ctx, agent, now);
  // an agent's card's other finished runs (a critic of the work) are on this card: Finish clears the piece of work, not one run of it
  finishCardsOtherRuns(ctx, agent, agents, now);
  ctx.invalidate();
  return { ledger: open };
}
