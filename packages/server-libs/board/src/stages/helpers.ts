/** Only the registered `--standing` field makes a standing helper, not the name, kind or task text. */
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
