import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { isDropped, isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { CliOpts } from '../../types.ts';

export const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** One call of `backlog VERB`: the store, the words after the verb and the lookups the verbs share. */
export interface Call {
  home: string;
  opts: CliOpts;
  /** the words after the verb: an id, a title */
  words: string[];
  store: BacklogStore;
  who: string | null;
  /** the stored card the first word names (an agent's card included, no adopt first) */
  found(): BacklogItem;
  /** the cards agents made (ADR-29): stored, but not listed in the backlog until adopted */
  implicit(): BacklogItem[];
  adoptCard(id: string | undefined, title: string | null, note?: string | null): AdoptedCard;
  adoptStarted(id: string | undefined, title: string | null, note?: string | null): BacklogItem;
}

type AdoptedCard = {
  card: BacklogItem;
  adopted: BacklogItem;
};

export type Verb = (call: Call) => unknown;

export function callOf(home: string, opts: CliOpts, words: string[]): Call {
  const store = new BacklogStore(home);
  const who = text(opts.by);
  const implicit = () =>
    store
      .items()
      .filter((one) => one.source === 'agent' && !isListed(one) && !isDropped(one))
      .map((one) => ({ ...one, implicit: true as const }));
  // any stored card by its id (ADR-29): a card an agent made needs no adopt first
  const found = () => {
    const item = store.items().find((one) => one.id === words[0]);
    if (!item) {
      throw new Error(`no backlog item ${words[0] || ''}`.trim());
    }
    return item;
  };
  // a card an agent made, listed in the backlog under its own id, as `adopt` and `drop` need it
  const adoptCard = (id: string | undefined, title: string | null, note?: string | null) => {
    if (store.listed().some((one) => one.id === id)) {
      throw new Error(`${id} is already a card`);
    }
    const card = implicit().find((one) => one.id === id);
    if (!card) {
      throw new Error(
        `no such card ${id ?? ''}: only a card an agent made (backlog list --implicit) can be adopted`.trim(),
      );
    }
    const adopted = store.adopt(card.id, { title, note, by: who ?? card.added_by });
    return { card, adopted };
  };
  // a card with a branch is started on it, so it reads as work done or under way: no Assign while its author runs, and a built
  // card on a branch reaches Ready instead of leaving the board. Start needs a branch, so a card with none stays open in the
  // Backlog (its runs still decide its column)
  const adoptStarted = (id: string | undefined, title: string | null, note?: string | null) => {
    const { card, adopted } = adoptCard(id, title, note);
    if (card.branch) {
      const first = runsOf(card, new AgentRegistry(home).agents())[0];
      const adder = who ?? first?.name ?? card.added_by;
      store.start(adopted.id, { branch: card.branch, repo: card.repo, by: adder });
    }
    return adopted;
  };
  return { home, opts, words, store, who, found, implicit, adoptCard, adoptStarted };
}
