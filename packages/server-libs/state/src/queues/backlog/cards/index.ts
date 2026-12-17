/** Backlog items turned into board cards: where each item sits, and which work card it rides on. */
import { sameAgentView } from '../claims.ts';
import { isDropped, isLanded, isOpenState, attachedTo, joinsWork, shippedHours } from './state.ts';
import { holdState, onHoldMark, placedColumn, wearsFindingsTag } from '../placed-column.ts';
import type { CardWait } from '../placed-column.ts';
import { placeByRuns, placeStarted } from './placement.ts';
import { backlogCardOf } from '../backlog-card.ts';
import type { CardPhase } from '../phase/index.ts';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BoardAgent, BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '../types.ts';

export { startLine } from '../backlog-card.ts';
export { keepsColumn, placedColumn } from '../placed-column.ts';
export type { CardWait } from '../placed-column.ts';

/** A started item that rides on a card: the card carries its "from backlog" mark and its runs' views, and a work card with no PR or story is titled by the item. */
export function mergeIntoWork(
  work: BoardCard,
  item: Pick<BacklogItem, 'id' | 'title' | 'state' | 'landed_at' | 'hold'>,
  views: BoardAgent[],
): void {
  work.from_backlog = [
    ...(work.from_backlog ?? []),
    { id: item.id, title: item.title, ...holdState(item) },
  ];
  for (const view of views) {
    if (!work.agents.some((one) => sameAgentView(one, view))) {
      work.agents.push(view);
    }
  }
  if (work.kind === 'work' && !work.pr && !work.story) {
    work.title = item.title;
  }
}

/** A closed or off-board PR sits on nothing, never on whatever else is on its branch; a card with no attach sits on none. */
export function cardRiddenOn(
  item: Pick<BacklogItem, 'attached' | 'pr'>,
  cards: BoardCard[],
): BoardCard | undefined {
  const attached = attachedTo(item);
  if (!attached) {
    return undefined;
  }
  if (item.pr) {
    return cards.find(
      (card) =>
        card.kind === 'work' &&
        card.pr?.number === item.pr &&
        (attached.repo ? sameRepo(card.repo, attached.repo) : !card.repo),
    );
  }
  const onBranch = (card: BoardCard, kind: BoardCard['kind']) =>
    card.kind === kind &&
    card.branch === attached.branch &&
    (attached.repo ? sameRepo(card.repo, attached.repo) : !card.repo);
  return (
    cards.find((card) => onBranch(card, 'work')) ?? cards.find((card) => onBranch(card, 'session'))
  );
}

type Waiting = { waits?: CardWait; phase?: CardPhase | null };

function settleWorkCard(
  work: BoardCard,
  marked: ReturnType<typeof onHoldMark>,
  waiting?: Waiting,
): void {
  const placed = placedColumn({
    column: work.column,
    held: !!marked.on_hold,
    waits: waiting?.waits,
    phase: waiting?.phase,
  });
  work.column = placed.column;
  if (placed.detail) {
    work.detail = placed.detail;
  }
  if (placed.story_ready) {
    work.story_ready = true;
  }
  if (waiting?.phase?.findings && wearsFindingsTag(work.column)) {
    work.findings = waiting.phase.findings;
  }
}

/** Whether an attached item (`joinsWork`) sat on the work or session card for its branch (its runs' views go there). */
function mergedIntoWorkCard(
  item: BacklogItem,
  homeOf: (item: BacklogItem) => BoardCard | undefined,
  views: BoardAgent[],
  waiting?: Waiting,
): boolean {
  const work = joinsWork(item) ? homeOf(item) : undefined;
  if (work) {
    mergeIntoWork(work, item, views);
    const marked = onHoldMark(item, work.agents);
    Object.assign(work, marked);
    settleWorkCard(work, marked, waiting);
  }
  return !!work;
}

/** What `backlogCards` may be told beyond the items, cards and time: what is known of each card's links, agents and phase. */
export interface BacklogCardsOptions {
  links?: Map<string, BoardStartedLinks>;
  views?: Map<string, BoardAgent[]>;
  phases?: Map<string, CardPhase | null>;
  homeOf?: (item: BacklogItem) => BoardCard | undefined;
  waits?: Map<string, CardWait>;
  doneHours?: number;
}

/** A started item is shown once: on its work card, else as a card of its own placed by its runs (`cardPhase`). */
export function backlogCards(
  items: BacklogItem[],
  cards: BoardCard[],
  nowMs: number,
  options: BacklogCardsOptions = {},
): BoardCard[] {
  const known = withDefaults(options, cards);
  const shown: BoardCard[] = [];
  for (const original of items) {
    const card = isDropped(original) ? null : cardOfItem(original, known, nowMs);
    if (card) {
      shown.push(card);
    }
  }
  return shown;
}

function withDefaults(
  { links, views, phases, homeOf, waits, doneHours }: BacklogCardsOptions,
  cards: BoardCard[],
): Required<BacklogCardsOptions> {
  return {
    links: links ?? new Map(),
    views: views ?? new Map(),
    phases: phases ?? new Map(),
    homeOf: homeOf ?? ((item) => cardRiddenOn(item, cards)),
    waits: waits ?? new Map(),
    doneHours: doneHours ?? shippedHours(),
  };
}

function cardOfItem(
  original: BacklogItem,
  { links, views, phases, homeOf, waits, doneHours }: Required<BacklogCardsOptions>,
  nowMs: number,
): BoardCard | null {
  const link = links.get(original.id);
  // an open item that landed (`done` with no `start`) is a started one
  const derived = isOpenState(original) && isLanded(original);
  const item: BacklogItem = derived ? { ...original, state: 'started' } : original;
  const itemViews = views.get(item.id) ?? [];
  const merged = mergedIntoWorkCard(item, homeOf, itemViews, {
    waits: waits.get(item.id),
    phase: phases.get(item.id),
  });
  if (merged) {
    return null;
  }
  const byRuns = placeByRuns(item, link, phases);
  const place =
    byRuns && item.state === 'started'
      ? placeStarted(item, link, byRuns, { nowMs, doneHours })
      : byRuns;
  if (!place) {
    return null;
  }
  const facts = { original, derived, link, views: itemViews, waits: waits.get(item.id) };
  return backlogCardOf(item, facts, place, phases);
}
