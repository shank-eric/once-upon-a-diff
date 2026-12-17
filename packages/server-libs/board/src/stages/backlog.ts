/**
 * The Backlog column: open items, and started ones marked onto the work cards they became. A started item is linked to
 * what is working it: worktrees on its branch, sessions, its registered agent, and whether it merged (backlog/links.ts).
 */
import { backlogCards } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { agentKey, sameAgentView } from '@once-upon-a-diff/state/queues/backlog/claims';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { BoardAgent, BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import { isLocalStoryCard } from '../columns/index.ts';
import { homeOf, NO_HOMES, ridingHomeOf, type Homes } from './homes.ts';
import { forgotten } from './agents.ts';
import type { BuildContext } from './types.ts';
import { cardPhasesReleased } from './card-phases.ts';
import {
  isDropped,
  isLanded,
  isShippedWithin,
  isAttached,
  joinsWork,
  shippedAt,
  shippedHours,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';

export { readBacklogLinks, type BoardLinkFacts } from './started-links.ts';
export {
  cardPhases,
  cardPhasesReleased,
  isPhased,
  latestWorkOf,
  readyOfCard,
  releasedIds,
  type CardPhasesOptions,
} from './card-phases.ts';

/**
 * Puts each agent whose run names a card on the work or session card of its started item's branch, before the columns are decided
 * (placeCards), so a running, gated or questioning author puts that card where its agent's state says. It changes the
 * cards given. The agent is held out of placeAgents, so this is the one place it appears. `views` is by item id.
 */
export function nestCardAgents(
  items: BacklogItem[],
  cards: BoardCard[],
  views: Map<string, BoardAgent[]>,
  homes: Homes = NO_HOMES,
): void {
  for (const item of items) {
    // an attached item may still be `open` (no `start`): its agents still ride its card
    const card = joinsWork(item) ? ridingHomeOf(item, cards, homes) : null;
    for (const view of card ? (views.get(item.id) ?? []) : []) {
      if (card && !card.agents.some((one) => sameAgentView(one, view))) {
        card.agents.push(view);
      }
    }
  }
}

/**
 * A session card that is on a work card (a started item rides on it, or a run of an author, fixer or storyteller does) is
 * Working, not Thinking: `thinking` is set where the sessions are placed, before these join the card, so it is cleared here,
 * before the columns are decided (placeCards). It changes the cards given. A research or helper run on a card is no work.
 */
export function keepWorkWorking(
  items: BacklogItem[],
  cards: BoardCard[],
  homes: Homes = NO_HOMES,
): void {
  const onWork = new Set<BoardCard>();
  for (const item of items) {
    const card = joinsWork(item) ? ridingHomeOf(item, cards, homes) : null;
    if (card) {
      onWork.add(card);
    }
  }
  for (const card of cards) {
    if (
      card.kind === 'session' &&
      (onWork.has(card) ||
        card.agents.some((agent) => agent.kind !== 'research' && agent.kind !== 'helper'))
    ) {
      for (const session of card.sessions) {
        delete session.thinking;
      }
    }
  }
}

/** What `markLandedWorks` reads: the backlog, the cards it marks, and what says a card landed. */
export interface MarkLandedOptions {
  items: BacklogItem[];
  cards: BoardCard[];
  nowMs: number;
  agents?: LedgerAgent[];
  homes?: Homes;
  doneHours?: number;
}

const landedMsOf = (item: BacklogItem): number => shippedAt(item, undefined, NaN) ?? NaN;

interface LandedWindow {
  landedMs: number;
  nowMs: number;
  doneHours: number;
  silent: Set<string>;
}

function landedWorkOf(item: BacklogItem, cards: BoardCard[], homes: Homes): BoardCard | undefined {
  if (isDropped(item) || !item.branch || !isLanded(item)) {
    return undefined;
  }
  const found = ridingHomeOf(item, cards, homes);
  if (!found || !cards.includes(found) || found.kind !== 'work' || !isLocalStoryCard(found)) {
    return undefined;
  }
  return found.story.id === item.story ? found : undefined;
}

function holdsLandedCard(
  agent: BoardAgent,
  { landedMs, nowMs, doneHours, silent }: LandedWindow,
): boolean {
  const endedMs = Date.parse(agent.ended_at ?? '');
  // a run parked in review on a landed card is over (landing finishes it now; older cards still carry theirs): it keeps nothing on the board
  return runIsOpen(agent)
    ? !silent.has(agent.key) && !agent.review
    : endedMs > landedMs && isShippedWithin(endedMs, nowMs, doneHours);
}

/**
 * A card that landed (`backlog done`, with or without a sha; its state may still be `open` if no `start` was written) has
 * finished the local story on its branch's work card, whether or not git can see it (a cherry-pick leaves the story's
 * head in no branch). Before the columns are decided, the work card is marked landed, so it is Done; `board_done_hours` after the
 * landing it is taken off the board, which the approval's APPROVED_DAYS never undoes, unless a session or an unfinished
 * agent is still on it, or one that ended after the landing within it (then it stays, without the story). A forgotten
 * agent (silent past STALE_MS) is not unfinished. It changes `cards`. The story must be the card's own: the one its story
 * slot names (frozen at landing), whatever its head or approval since. A card with a PR follows its PR, and a session card has no story.
 */
export function markLandedWorks({
  items,
  cards,
  nowMs,
  agents = [],
  homes = NO_HOMES,
  doneHours = shippedHours(),
}: MarkLandedOptions): void {
  const silent = new Set(agents.filter((agent) => forgotten(agent, nowMs)).map(agentKey));
  for (const item of items) {
    // the card as it is, not as narrowed: a long-landed one loses its story below
    const card = landedWorkOf(item, cards, homes);
    if (!card) {
      continue;
    }
    const landedMs = landedMsOf(item);
    if (isShippedWithin(landedMs, nowMs, doneHours)) {
      card.landed = { card: item.id, at: item.landed_at ?? '' };
    } else if (
      card.sessions.length ||
      card.agents.some((agent) => holdsLandedCard(agent, { landedMs, nowMs, doneHours, silent }))
    ) {
      card.story = null;
    } else {
      cards.splice(cards.indexOf(card), 1);
    }
  }
}

/** What the Backlog's cards read besides the items. */
export interface AssignFacts {
  /** what the worktree scanner has: whether a built card's branch is pushed (ready.ts) */
  trees?: WorktreeFacts[];
}

/** What `addBacklogCards` reads: the build, the cards so far, the backlog and what is known of it. */
export interface AddBacklogCardsOptions {
  ctx: BuildContext;
  cards: BoardCard[];
  backlogItems: BacklogItem[];
  links: Map<string, BoardStartedLinks>;
  facts: AssignFacts;
  views?: Map<string, BoardAgent[]>;
  agents?: LedgerAgent[];
  homes?: Homes;
}

/**
 * The backlog's cards: an open item is a card in Backlog, a started one is marked
 * onto the card of its branch (`from_backlog`, which changes the card given) or is a card of its own while it is worked
 * or done. Returns the new cards, to go after the others.
 */
export function addBacklogCards({
  ctx,
  cards,
  backlogItems,
  links,
  facts: { trees = [] },
  views = new Map(),
  agents = [],
  homes = NO_HOMES,
}: AddBacklogCardsOptions): BoardCard[] {
  const { nowMs } = ctx;
  const { phases, waits } = cardPhasesReleased({
    ctx,
    backlogItems,
    agents,
    trees,
    homeCard: (item) =>
      isAttached(item) ? ridingHomeOf(item, cards, homes) : homeOf(homes, item.id, item, cards),
  });
  const added = backlogCards(backlogItems, cards, nowMs, {
    links,
    views,
    phases,
    homeOf: (item) => ridingHomeOf(item, cards, homes),
    waits,
    doneHours: ctx.settings.doneHours,
  });
  return added;
}
