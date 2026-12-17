/* The runs `once-upon compact` moved out of agents.jsonl, folded like the log; the board never reads them, `card status` does. */
import { readArchive } from '@once-upon-a-diff/adapters/stores/fs/archive';
import type { AgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { foldAgentEvents, parseAgentEvents } from './events.ts';
import type { LedgerAgent } from './ledger.ts';

/** The archived events, oldest first (none when nothing was archived). */
export const archivedAgentEvents = (home: string): AgentEvent[] =>
  parseAgentEvents(readArchive(home, 'agents'));

/** The archived runs (none when nothing was archived). */
export function archivedAgents(home: string): LedgerAgent[] {
  return foldAgentEvents(archivedAgentEvents(home));
}
