/** Ending a run whose subagent stopped without finishing it: the SubagentStop hook's auto-finish, and the commit a swept run keeps. */
import { canAutoEnd, endOfStopped, finishedItsBeats } from '../auto-end.ts';
import type { AgentResult } from '../agent-types.ts';
import { madeAboveBase } from '../made.ts';
import type { LedgerAgent } from '../ledger.ts';
import { finish } from './finish.ts';
import type { RegistryCore } from './types.ts';

/**
 * The commit an author's branch holds above its start tip and main, for a run the sweep stops or fails (finish records one itself
 * only for a `done` author): the card keeps its work built, so an ack or a stop never sends it back to Backlog. Nothing for any
 * other kind.
 */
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

/**
 * Ends the run of `sid:name` whose subagent has stopped without finishing it (the SubagentStop hook, `agent auto-finish`):
 * `finish --by auto-finish`: an author's or a critic's run (work that owes a commit or findings) is `failed`, outcome
 * "stopped without agent finish", so its card shows a failure and not a Done it never reported; any other kind (a helper,
 * researcher, storyteller) is `done`, outcome `auto-finished`. Only a run still `running` or `fixing`: never one parked on a
 * person (plan, waiting, review), one already over, a standing helper, an editor or a parent session's own run (`--self`),
 * which idle between requests by design. A later finish by the agent replaces this one (events.ts). Returns the run it ended, or null when it ended none.
 */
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
