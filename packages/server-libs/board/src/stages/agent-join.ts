import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isStoryteller, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { BoardAgent, BoardCard, BoardColumn } from '@once-upon-a-diff/contracts/types';
import { isFinished } from './agents.ts';
import { homeOf, type Homes } from './homes.ts';

/** The work card of the PR a card-less storyteller recorded, or undefined (no PR or no such card: it is a card of its own). */
function storytellerHome(agent: LedgerAgent, cards: BoardCard[]): BoardCard | undefined {
  if (agent.card || !isStoryteller(agent) || !agent.repo || !agent.pr) {
    return undefined;
  }
  return cards.find(
    (card) =>
      card.kind === 'work' && card.pr?.number === agent.pr && sameRepo(card.repo, agent.repo),
  );
}

interface Head {
  card: BoardCard;
  agent: LedgerAgent;
  stale: boolean;
}

/** Where a run goes when it joins a card that is already on the board, or null when it gets a card of its own. */
export interface Landing {
  heads: Map<string, Head>;
  cards: BoardCard[];
  homes: Homes;
}

export interface Joining {
  agent: LedgerAgent;
  view: BoardAgent;
  column: BoardColumn;
  implicit: BacklogItem | null;
}

// a run silent for STALE_MS (a storyteller the sweep never closes) never decides the card's column, as the head or
// not: a live run takes it from a finished or a silent head, and a finished run takes it from a silent head
const takesColumnFrom = (head: Head, agent: LedgerAgent, view: BoardAgent): boolean =>
  !view.stale && (head.stale || (isFinished(head.agent) && !isFinished(agent)));

/**
 * Puts a run on the card it belongs to when there is one (and says so): an implicit card rides on the card its recorded attach
 * names, as a backlog card does (homes.ts): one piece of work, one card. A storyteller with no card joins the work card of the PR
 * it recorded (`--pr`), and with no PR it is a card of its own; any other run with no card never nests. A later run of an implicit
 * card goes on the card of its head, which keeps the head's column unless the head is over and this run is still going: then it
 * is this run's.
 */
export function joinExistingCard(
  { heads, cards, homes }: Landing,
  { agent, view, column, implicit }: Joining,
): boolean {
  const home = implicit
    ? homeOf(homes, implicit.id, implicit, cards)
    : storytellerHome(agent, cards);
  if (home) {
    home.agents.push(view);
    return true;
  }
  const head = implicit ? heads.get(implicit.id) : undefined;
  if (!head) {
    return false;
  }
  head.card.agents.push(view);
  if (takesColumnFrom(head, agent, view)) {
    head.card.column = view.gate ? 'checks' : column;
    head.stale = false;
  }
  return true;
}
