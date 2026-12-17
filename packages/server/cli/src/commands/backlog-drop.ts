import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { cardLookup } from '@once-upon-a-diff/state/queues/backlog/index';
import { dropRunsProblem, runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { isDropped, isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { restoreArchivedCard } from '@once-upon-a-diff/state/queues/backlog/archive';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { out } from '../output.ts';
import { text, type Call } from './backlog-call.ts';

/** Why a card cannot be dropped into `into`, or null: its runs stay on their own repo's cards, and a closed card takes none. */
function dropIntoProblem(
  item: BacklogItem,
  into: string,
  stored: ReturnType<ReturnType<typeof cardLookup>>,
  target: { repo: string | null } | null,
): string | null {
  if (into === item.id) {
    return `${item.id} cannot be dropped into itself`;
  }
  if (isDropped(item)) {
    return `${item.id} is already dropped`;
  }
  if (!target) {
    return `no card ${into}: drop ${item.id} into a backlog card or an implicit card`;
  }
  if (stored?.closed) {
    return `${into} is ${stored.closed}: it takes no runs, so drop ${item.id} into another card`;
  }
  if (item.repo && target.repo && !sameRepo(item.repo, target.repo)) {
    return `${item.id} is on ${item.repo} and ${into} on ${target.repo}: runs stay on their own repo's cards`;
  }
  return null;
}

function dropWithoutInto(call: Call, item: BacklogItem, fresh: BacklogItem | undefined) {
  const problem = dropRunsProblem(item, new AgentRegistry(call.home).agents());
  if (problem) {
    throw new Error(problem);
  }
  const dropped = fresh ? call.adoptCard(item.id, null).adopted : item;
  call.store.drop(dropped.id, call.who);
  return out(`${dropped.id} dropped: ${dropped.title}`);
}

function dropInto(call: Call, item: BacklogItem, fresh: BacklogItem | undefined, into: string) {
  const { store, who, implicit } = call;
  // --into: its runs move to another card first, then the card goes. The runs are moved one event each, so a failure
  // part-way leaves the card undropped and running it again moves what is left
  const registry = new AgentRegistry(call.home);
  const stored = cardLookup(store)(into);
  const problem = dropIntoProblem(
    item,
    into,
    stored,
    stored ?? implicit().find((one) => one.id === into) ?? null,
  );
  if (problem) {
    throw new Error(problem);
  }
  const runs = runsOf(item, registry.agents());
  for (const run of runs) {
    registry.setCard(run, into, { by: who ?? undefined });
  }
  if (!fresh) {
    store.drop(item.id, who);
  }
  return out(
    `${item.id} dropped: ${item.title} (moved ${runs.length} run${runs.length === 1 ? '' : 's'} onto ${into})`,
  );
}

export function drop(call: Call) {
  const { opts, words, store, implicit, found } = call;
  // an implicit card that was never adopted is only its runs: a drop with no --into takes it (adopted first, then dropped).
  // A card with an open run is refused: it would be left on no card
  if (words[0]) {
    restoreArchivedCard(call.home, words[0]);
  }
  const fresh = implicit().find((one) => one.id === words[0]);
  // a card the keeper stored for a story is only its work, like an implicit one: it drops without being adopted
  const storyCard = store
    .items()
    .find((one) => one.id === words[0] && one.source === 'story' && !isListed(one));
  const item = fresh ?? storyCard ?? found();
  const into = text(opts.into);
  return into ? dropInto(call, item, fresh, into) : dropWithoutInto(call, item, fresh);
}

export function reopen({ home, store, who, words, found }: Call) {
  // a card `once-upon compact` archived comes back into backlog.jsonl first
  if (words[0]) {
    restoreArchivedCard(home, words[0]);
  }
  const item = found();
  store.reopen(item.id, who);
  return out(`${item.id} reopened: ${item.title}`);
}
