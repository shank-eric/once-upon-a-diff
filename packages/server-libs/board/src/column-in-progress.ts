import { holdsWaiting } from '@once-upon-a-diff/state/queues/backlog/phase';
import { isStoryteller } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardColumn } from '@once-upon-a-diff/contracts/types';
import type { ColumnInput } from './column-input.ts';

/**
 * A session on the card is waiting, and not on a story review its own run is parked on: that session's idle notice is the
 * review, which is Ready (a session's runs put it on the card, `sessionHomes`; it may be one an app restart left behind).
 */
function isAsking(
  session: ColumnInput['sessions'][number],
  agents: ColumnInput['agents'],
): boolean {
  const onReview = agents.some(
    (agent) => agent.review && !!agent.sid && !!session.id?.startsWith(agent.sid),
  );
  return session.status === 'waiting' && !onReview;
}

/** A session or agent on the card is blocked on a question (`holdsWaiting`: the agents that ask you, phase rows 1 and 3b). */
function isWaiting({ sessions, agents }: Pick<ColumnInput, 'sessions' | 'agents'>): boolean {
  return sessions.some((session) => isAsking(session, agents)) || agents.some(holdsWaiting);
}

/** An agent on the card is at an automated gate (a plan to check, a critic running, a story being written, findings being fixed). */
function hasGate({ agents }: Pick<ColumnInput, 'agents'>): boolean {
  return agents.some((agent) => agent.gate);
}

/** A session or agent on the card is busy, or a session is building its story, or an agent a session launched is running. */
function isWorking({
  sessions,
  agents,
  building,
  launched,
}: Pick<ColumnInput, 'sessions' | 'agents' | 'building' | 'launched'>): boolean {
  return (
    !!building ||
    (launched?.running ?? 0) > 0 ||
    sessions.some((session) => session.status === 'working' && !session.thinking) ||
    // a storyteller silent for an hour is dead: it is not working, and holds no gate (stages/agents.ts)
    agents.some(
      (agent) =>
        agent.state === 'running' &&
        !((isStoryteller(agent) || agent.kind === 'helper') && agent.stale),
    )
  );
}

/** The column of a card that is being worked on or waits on an answer: Waiting, Checks, Working or Thinking, else null. */
export function inProgressColumn({
  sessions,
  agents,
  building,
  launched,
}: ColumnInput): BoardColumn | null {
  if (isWaiting({ sessions, agents })) {
    return 'waiting';
  }
  if (hasGate({ agents })) {
    return 'checks';
  }
  if (isWorking({ sessions, agents, building, launched })) {
    return 'working';
  }
  if (sessions.some((session) => session.status === 'working' && session.thinking)) {
    return 'thinking';
  }
  return null;
}
