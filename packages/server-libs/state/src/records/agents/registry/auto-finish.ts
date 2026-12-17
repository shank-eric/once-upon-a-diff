/** Ending a run whose subagent stopped without finishing it: the SubagentStop hook's auto-finish, and the commit a swept run keeps. */
import { canAutoEnd, endOfStopped, finishedItsBeats } from '../auto-end.ts';
import type { AgentResult } from '../agent-types.ts';
import { madeAboveBase } from '../made.ts';
import type { LedgerAgent } from '../ledger.ts';
import { finish } from './finish.ts';
import type { RegistryCore } from './types.ts';

/** Finish records a commit only for a `done` author, so a run the sweep stops or fails records it here and an ack never sends the card back to Backlog. */
export function keptCommit(agent: LedgerAgent): { result?: AgentResult } {
  const made = agent.kind === 'author' ? madeAboveBase(agent) : null;
  return made ? { result: made } : {};
}

/** How a quiet author ends (`endOfStopped`), with the commit its branch gained recorded on the run, whether it ended failed or done. */
export function endedByQuiet(agent: LedgerAgent) {
  const kept = keptCommit(agent);
  const end = endOfStopped(agent, !!kept.result && finishedItsBeats(agent));
  return { ...end, ...kept };
}

/** A later finish by the agent replaces this one (events.ts). */
export function autoFinish(registry: RegistryCore, sid: string, name: string): LedgerAgent | null {
  const agent = registry.agents().find((one) => one.sid === sid && one.name === name);
  if (!agent?.run || !canAutoEnd(agent)) {
    return null;
  }
  try {
    return finish(registry, name, {
      sid,
      run: agent.run,
      ...endedByQuiet(agent),
      by: 'auto-finish',
    });
  } catch {
    // another writer ended it first: the run is over either way
    return null;
  }
}
