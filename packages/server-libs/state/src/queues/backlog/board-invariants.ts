/** A research card is not asked for a link: it has no branch and shows by its research run. */
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { attachedTo, isClosed, isOnHold, isListed, joinsWork } from './cards/state.ts';
import { runIsOpen } from '../../records/agents/events.ts';
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import { agentKey } from './claims.ts';
import { keepsColumn } from './cards/index.ts';
import type { BacklogItem } from './types.ts';

/** What the predicates read of a board card: its column and the stored cards and runs it carries. */
export interface InvariantCard {
  id: string;
  kind?: string;
  repo?: string | null;
  branch?: string | null;
  column: string;
  backlog?: { id: string } | null;
  from_backlog?: { id: string }[] | null;
  agents?: { key: string; state: string; review?: boolean }[] | null;
  sessions?: { id: string }[] | null;
}

type Item = Pick<BacklogItem, 'id' | 'source' | 'state' | 'landed_at' | 'hold' | 'attached'> & {
  pr?: number | null;
  someday?: boolean;
};

/** What the predicates read of a run: the card it names, its key as the board shows it, and whether it is open. */
export interface InvariantRun {
  card?: string | null;
  key: string;
  open: boolean;
}

/** An open run on a card that has a later run is left behind, as the board leaves it. */
export function invariantRunsOf(agents: LedgerAgent[]): InvariantRun[] {
  const runs = agents.flatMap((agent) => [...(agent.earlier ?? []), agent]);
  const latest = new Map<string, number>();
  for (const run of runs) {
    const started = run.started?.getTime() ?? 0;
    latest.set(run.card ?? '', Math.max(latest.get(run.card ?? '') ?? 0, started));
  }
  return runs.map((run) => ({
    card: run.card,
    key: agentKey(run),
    open: runIsOpen(run) && (run.started?.getTime() ?? 0) >= (latest.get(run.card ?? '') ?? 0),
  }));
}

/** The stored card ids a board card carries: its own backlog card and the ones merged onto it. */
export const carriedBy = (card: InvariantCard): string[] => [
  ...(card.backlog ? [card.backlog.id] : []),
  ...(card.from_backlog ?? []).map((one) => one.id),
];

const carriersOf = (id: string, cards: InvariantCard[]): InvariantCard[] =>
  cards.filter((card) => carriedBy(card).includes(id));

/** The listed cards that are not closed: the ones the board shows. */
const shownItems = <T extends Item>(items: T[]): T[] =>
  items.filter((item) => isListed(item) && !isClosed(item));

/** The work and session cards on the repo and branch a card's `attach` names. */
function onAttachBranch(item: Item, cards: InvariantCard[]): InvariantCard[] {
  const attached = attachedTo(item);
  // a card with a PR sits only on that PR's card, never on whatever else is on its branch
  return attached && !item.pr
    ? cards.filter(
        (card) =>
          (card.kind === 'work' || card.kind === 'session') &&
          card.branch === attached.branch &&
          (attached.repo ? sameRepo(card.repo ?? null, attached.repo) : !card.repo),
      )
    : [];
}

function looseOnAttach(item: Item, cards: InvariantCard[]): InvariantCard[] {
  if (!joinsWork(item)) {
    return [];
  }
  const onBranch = onAttachBranch(item, cards);
  return onBranch.some((card) => carriedBy(card).includes(item.id))
    ? []
    : onBranch.filter((card) => card.kind === 'work' && !carriedBy(card).length);
}

/** A card with no carrier is a problem only when `requireShown` says the caller knows what shows. */
export function cardsOnceProblems(input: {
  cards: InvariantCard[];
  items: Item[];
  offBoard?: ReadonlySet<string>;
  requireShown?: boolean;
}): string[] {
  const { cards, items, offBoard = new Set(), requireShown = true } = input;
  return shownItems(items).flatMap((item) => {
    const carriers = carriersOf(item.id, cards);
    if (carriers.length > 1) {
      return [
        `${item.id} shows ${carriers.length} times: ${carriers.map((card) => card.id).join(', ')}`,
      ];
    }
    const loose = looseOnAttach(item, cards);
    if (loose.length) {
      return [
        `${item.id} shows on ${carriers[0]?.id ?? 'no card'} and its work on ${loose[0]!.id} beside it (its attach names that branch)`,
      ];
    }
    return !carriers.length && requireShown && !offBoard.has(item.id)
      ? [`${item.id} is a listed card and shows on no board card`]
      : [];
  });
}

export function heldProblems(input: {
  cards: InvariantCard[];
  items: Item[];
  runs: InvariantRun[];
}): string[] {
  const { cards, items, runs } = input;
  return shownItems(items)
    .filter(isOnHold)
    .flatMap((item) =>
      [...new Set([...carriersOf(item.id, cards), ...onAttachBranch(item, cards)])]
        .filter((card) => card.column !== 'hold' && !keepsItsColumn(card, item.id, runs))
        .map((card) => `${item.id} is on hold, but ${card.id} is in ${card.column}, not On hold`),
    );
}

/** Whether a run on the card keeps it out of On hold: one of the card's agents (by key) that names the item and is open and not parked on a review. */
function keepsItsColumn(card: InvariantCard, id: string, runs: InvariantRun[]): boolean {
  const named = new Set(runs.filter((run) => run.card === id).map((run) => run.key));
  return (card.agents ?? []).some((agent) => named.has(agent.key) && keepsColumn(agent));
}

export function columnAgreementProblems(input: {
  cards: InvariantCard[];
  expected: ReadonlyMap<string, string>;
  allowed?: (board: string, expected: string) => boolean;
}): string[] {
  const { cards, expected, allowed = () => false } = input;
  return [...expected].flatMap(([id, column]) =>
    carriersOf(id, cards)
      .filter((card) => card.column !== column && !allowed(card.column, column))
      .map((card) => `${id} is in ${card.column} on ${card.id}, card status says ${column}`),
  );
}

/** (d) Every open run that names a shown card appears among the agents of a board card that carries it. */
export function runsShowProblems(input: {
  cards: InvariantCard[];
  items: Item[];
  runs: InvariantRun[];
}): string[] {
  const { cards, items, runs } = input;
  const shown = new Set(shownItems(items).map((item) => item.id));
  return runs
    .filter((run) => run.open && run.card && shown.has(run.card))
    .filter((run) => {
      const carriers = carriersOf(run.card as string, cards);
      const shows = (card: InvariantCard) =>
        (card.agents ?? []).some((agent) => agent.key === run.key);
      return carriers.length > 0 && !carriers.some(shows);
    })
    .map((run) => `run ${run.key} names ${run.card}, and no card carrying it shows the run`);
}

export function sessionsOnceProblems(input: {
  cards: InvariantCard[];
  live: string[];
  setAside: ReadonlySet<string>;
}): string[] {
  const { cards, live, setAside } = input;
  return live
    .filter((session) => !setAside.has(session))
    .flatMap((session) => {
      const carriers = cards.filter((card) =>
        (card.sessions ?? []).some((one) => one.id === session),
      );
      return carriers.length === 1
        ? []
        : [
            `session ${session.slice(0, 8)} is on ${carriers.length} cards: ${carriers.map((card) => card.id).join(', ')}`,
          ];
    });
}

export const boardProblems = (input: {
  cards: InvariantCard[];
  items: Item[];
  runs: InvariantRun[];
}): string[] => [
  ...cardsOnceProblems({ ...input, requireShown: false }),
  ...heldProblems(input),
  ...runsShowProblems(input),
];
