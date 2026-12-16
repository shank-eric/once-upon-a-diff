/**
 * Standing helpers: an agent registered with `once-upon agent start --standing` is a long-lived helper the session reaches by
 * SendMessage (the backlog clerk), not work to finish. It never has a card, in Waiting, Done or anywhere else; the page
 * shows it in a row at the bottom, like the listeners, for as long as its session lives and it has been heard from.
 * Only the registered field says so: not the name, the kind or the task text.
 */
import { isFinished } from './agents.ts';
import { lastActivity, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardHelper, BoardSession } from '@once-upon-a-diff/contracts/types';
import { HELPER_IDLE_MS, isSilentPast } from '@once-upon-a-diff/terms/run-windows';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';

export const isStandingHelper = (agent: Pick<LedgerAgent, 'standing'>): boolean =>
  agent.standing === true;

function shownHelperActivity(agent: LedgerAgent, nowMs: number): Date | null {
  const last = lastActivity(agent);
  if (
    !isStandingHelper(agent) ||
    isFinished(agent) ||
    !last ||
    isSilentPast(last.getTime(), nowMs, HELPER_IDLE_MS)
  ) {
    return null;
  }
  return last;
}

/**
 * The helpers to show: marked agents that are running or waiting (a done, failed or stopped one is over), whose launching
 * session is still live, with an event inside `HELPER_IDLE_MS`. Name order.
 */
export function standingHelpers(
  agents: LedgerAgent[],
  live: LiveSession[],
  sessionViews: Map<string, BoardSession>,
  nowMs: number,
): BoardHelper[] {
  const helpers: BoardHelper[] = [];
  for (const agent of agents) {
    const last = shownHelperActivity(agent, nowMs);
    if (!last) {
      continue;
    }
    const session = live.find((one) => one.session.startsWith(agent.sid));
    if (!session) {
      continue;
    }
    const view = sessionViews.get(session.session);
    helpers.push({
      name: agent.name,
      state: agent.state === 'waiting' ? 'waiting' : 'handling',
      session: session.session,
      title: view?.title ?? null,
      can_focus: view?.focus ?? false,
      last_request_at: last.toISOString(),
    });
  }
  return helpers.sort((first, second) => first.name.localeCompare(second.name));
}
