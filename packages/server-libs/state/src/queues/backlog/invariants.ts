/**
 * Facts that hold between records, one named predicate each (the files' shapes are checked on read; these are the joins nothing
 * else checks). `once-upon doctor` and the card keeper report what they find and never change a file.
 * (a) one open card per repo and feature branch, (b) one open card per story, (c) no open card whose work is already in the
 * default branch, (d) no open run on a closed card.
 */
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { branchKey } from '@once-upon-a-diff/terms/ids';
import { runIsOpen } from '../../records/agents/events.ts';
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import { isClosed } from './card-state.ts';
import { runsOf } from './phase.ts';
import type { BacklogItem } from './types.ts';

type Card = Pick<BacklogItem, 'id' | 'repo' | 'branch' | 'story' | 'state' | 'landed_at'>;

/** The groups of two or more open cards (set aside or on hold ones too) that have the same key; a card with no key is in none. */
function sharedBy(items: Card[], keyOf: (card: Card) => string | null): Card[][] {
  const groups = new Map<string, Card[]>();
  for (const card of items.filter((one) => !isClosed(one))) {
    const key = keyOf(card);
    if (key) {
      groups.set(key, [...(groups.get(key) ?? []), card]);
    }
  }
  return [...groups.values()].filter((cards) => cards.length > 1);
}

const idsOf = (cards: Card[]): string => cards.map((card) => card.id).join(', ');

/** (a) A repo's feature branch with more than one open card: one piece of work, several cards. */
export const sharedBranchProblems = (items: Card[]): string[] =>
  sharedBy(items, (card) =>
    card.repo && isFeatureBranch(card.branch) ? branchKey(card.repo, card.branch) : null,
  ).map((cards) => `${idsOf(cards)} are open on ${cards[0]!.repo}@${cards[0]!.branch}`);

/** (b) A story named by more than one open card. */
export const sharedStoryProblems = (items: Card[]): string[] =>
  sharedBy(items, (card) => card.story).map(
    (cards) => `${idsOf(cards)} are open for story ${cards[0]!.story}`,
  );

/**
 * (c) An open card whose work is already in the default branch (landed, never closed). `tipsOf` gives the shas that stand for the
 * card's work and `inDefault` says whether the default branch has one: the reads that need git, left to the caller so this stays pure.
 */
export function landedOpenProblems(
  items: Card[],
  tipsOf: (card: Card) => string[],
  inDefault: (card: Card, sha: string) => boolean,
): string[] {
  return items
    .filter((card) => !isClosed(card))
    .flatMap((card) => {
      const tip = tipsOf(card).find((sha) => inDefault(card, sha));
      return tip
        ? [
            `${card.id} is open, but ${tip.slice(0, 9)} is in the default branch (backlog done ${card.id})`,
          ]
        : [];
    });
}

/** (d) A run still going on a closed card: it has nothing left to work on. */
export const closedCardRunProblems = (items: Card[], agents: LedgerAgent[]): string[] =>
  items.filter(isClosed).flatMap((card) =>
    runsOf(card, agents)
      .filter(runIsOpen)
      .map((run) => `${run.name} is ${run.state} on closed card ${card.id}`),
  );

/** The invariants that need nothing but the cards, for the card keeper to check after each pass. */
export const cardOnlyInvariantProblems = (items: Card[]): string[] => [
  ...sharedBranchProblems(items),
  ...sharedStoryProblems(items),
];
