import { runIsOpen } from '../../../records/agents/events.ts';
import type { LedgerAgent } from '../../../records/agents/ledger.ts';
import { clean } from '@once-upon-a-diff/foundation/input';
import { displayStateOf, isClosed, isDropped, isLanded, isOpenState } from '../cards/state.ts';
import { waitChainReaches } from '../fold/index.ts';
import type { MoveTo } from '../inputs.ts';
import { workAgent } from '../phase/index.ts';
import { NOTE_MAX, byName, findItem } from './checks.ts';
import type { CardEvent } from './writes.ts';
import type { BacklogItem } from '../types.ts';

export function holdEvent(
  item: BacklogItem,
  held: boolean,
  who?: string | null,
  reason?: string | null,
): CardEvent {
  if (isClosed(item)) {
    throw new Error(
      `${item.id} is ${displayStateOf(item)}, only a card still open or started can be on hold`,
    );
  }
  const why = held ? clean(reason, 'the reason', NOTE_MAX, true) : '';
  return {
    op: 'hold',
    id: item.id,
    on: held,
    ...(why ? { reason: why } : {}),
    by: byName(who),
  };
}

export function flagEvent(
  kind: 'skip_critic' | 'research',
  item: BacklogItem,
  marked: boolean,
  who?: string | null,
): CardEvent {
  if (isDropped(item)) {
    throw new Error(`${item.id} was dropped`);
  }
  return { op: kind, id: item.id, on: marked, by: byName(who) };
}

export function afterEvent(
  item: BacklogItem,
  other: string | null,
  items: BacklogItem[],
  who?: string | null,
): CardEvent {
  if (isDropped(item)) {
    throw new Error(`${item.id} was dropped`);
  }
  const target = other ? findItem(items, other) : null;
  if (target?.id === item.id) {
    throw new Error(`${item.id} cannot wait for itself`);
  }
  if (target && waitChainReaches(target, item.id, items)) {
    throw new Error(
      `${target.id} already waits for ${item.id}, so ${item.id} would wait in a cycle`,
    );
  }
  return {
    op: 'after',
    id: item.id,
    ...(target ? { other: target.id } : {}),
    by: byName(who),
  };
}

export function somedayEvent(
  item: BacklogItem,
  aside: boolean,
  who?: string | null,
  agents: LedgerAgent[] = [],
): CardEvent {
  if (aside && (!isOpenState(item) || isLanded(item))) {
    throw new Error(`${item.id} is ${displayStateOf(item)}, only an open card can be someday`);
  }
  // a finished run's card is free; dispatch registers its run in the same call, so a card just handed out has one
  const run = workAgent(item, agents);
  if (aside && run && runIsOpen(run)) {
    throw new Error(`${item.id} is worked by ${run.name}: it can be someday once that run is over`);
  }
  return { op: 'someday', id: item.id, on: aside, by: byName(who) };
}

export function moveEvent(
  id: string,
  where: MoveTo,
  who: string | null | undefined,
  items: BacklogItem[],
): CardEvent {
  const name = byName(who);
  if ('before' in where) {
    if (where.before === id || !items.some((one) => one.id === where.before)) {
      throw new Error(`no backlog item ${where.before} to put it before`);
    }
    return { op: 'move', id, before: where.before, by: name };
  }
  if (where.edge === 'top' || where.edge === 'bottom') {
    return { op: 'move', id, edge: where.edge, by: name };
  }
  throw new Error('move it before another item, or to the top or bottom');
}
