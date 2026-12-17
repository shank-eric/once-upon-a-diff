/* Pure: a quiet run shows ended, and open again if it writes again; the CLI sweep writes the end, for authors and critics only. */
import { QUIET_MS } from '@once-upon-a-diff/state/records/agents/events';
import {
  canAutoEnd,
  endOfStopped,
  quietSign,
} from '@once-upon-a-diff/state/records/agents/auto-end';
import { lastActivity, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import {
  livenessKey,
  type LivenessQuery,
} from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';

/** The open runs whose transcript is worth looking for (those `endDeadRuns` could end), as the adapter's queries. */
export function runsToJudge(agents: LedgerAgent[]): LivenessQuery[] {
  return agents
    .filter((agent) => canAutoEnd(agent) && agent.started)
    .map((agent) => ({
      sid: agent.sid,
      name: agent.name,
      startedMs: (agent.started as Date).getTime(),
    }));
}

export function endDeadRuns(
  agents: LedgerAgent[],
  lastWrite: ReadonlyMap<string, number>,
  nowMs: number,
): LedgerAgent[] {
  if (!lastWrite.size) {
    return agents;
  }
  return agents.map((agent) => {
    const wrote = lastWrite.get(livenessKey(agent)) as number | undefined;
    const sign = quietSign(agent, wrote);
    if (sign === null || !wrote) {
      return agent;
    }
    const logged = lastActivity(agent)?.getTime() ?? 0;
    if (nowMs - sign > QUIET_MS) {
      // dead from `sign + QUIET_MS` (the moment the rule says so): that is when it ended and when its stay begins, so a
      // finished run's card (30 minutes, or an author's hour) is shown for its stay from here, not from a sign already past
      const died = new Date(sign + QUIET_MS);
      return {
        ...agent,
        ...endOfStopped(agent),
        review: false,
        ended: died,
        lastEvent: died,
      };
    }
    return wrote > logged ? { ...agent, lastEvent: new Date(wrote) } : agent;
  });
}
