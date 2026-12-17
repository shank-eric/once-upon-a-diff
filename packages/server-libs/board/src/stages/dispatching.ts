import { isSelfName } from '@once-upon-a-diff/terms/ids';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { isRunning } from './agents.ts';

export interface Launched {
  /** the agents it launched that are running now (open and not silent past their limit) */
  running: LedgerAgent[];
}

export function launchedBy(agents: LedgerAgent[], nowMs: number): Map<string, Launched> {
  const found = new Map<string, Launched>();
  for (const agent of agents) {
    if (isSelfName(agent.name)) {
      continue;
    }
    const one = found.get(agent.sid) ?? { running: [] };
    if (isRunning(agent, nowMs)) {
      one.running.push(agent);
    }
    found.set(agent.sid, one);
  }
  return found;
}
