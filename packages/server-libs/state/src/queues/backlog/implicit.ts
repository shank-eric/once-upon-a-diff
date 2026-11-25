/**
 * Live cards (ADR-27, ADR-29): which cards have a run going. One is live while a run on it is open and not stale. Pure.
 */
import { runIsLive } from '../../records/agents/events.ts';
import type { LedgerAgent } from '../../records/agents/ledger.ts';

/** The ids of the cards with a run that is open and is live (open, a sign of life inside its kind's limit). */
export function liveCardIds(agents: LedgerAgent[], nowMs: number): Set<string> {
  return new Set(
    agents
      .flatMap((agent) => [...(agent.earlier ?? []), agent])
      .filter((run) => !!run.card && runIsLive(run, nowMs))
      .map((run) => run.card as string),
  );
}
