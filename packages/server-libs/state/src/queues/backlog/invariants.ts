/**
 * Facts that hold between records, one named predicate each (the files' shapes are checked on read; these are the joins nothing
 * else checks). `once-upon doctor` and the card keeper report what they find and never change a file.
 * (a) one open card per repo and feature branch, (b) one open card per story, (c) no open card whose work is already in the
 * default branch, (d) no open run on a closed card, (e) a story and its card name each other (an empty slot is not judged), (f) an open card with a PR has a branch
 * (a reset card is not judged),
 * (g) one open card per repo and PR.
 */
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { branchKey, prKey, sameRepo } from '@once-upon-a-diff/terms/ids';
import { runIsOpen } from '../../records/agents/events.ts';
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import { isClosed, wasReset } from './cards/state.ts';
import { runsOf } from './phase/index.ts';
import type { BacklogItem } from './types.ts';

type Card = Pick<
  BacklogItem,
  'id' | 'repo' | 'branch' | 'story' | 'state' | 'landed_at' | 'pr' | 'reset_at'
>;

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

export const sharedPrProblems = (items: Card[]): string[] =>
  sharedBy(items, (card) => (card.repo && card.pr ? prKey(card.repo, card.pr) : null)).map(
    (cards) => `${idsOf(cards)} are open for ${cards[0]!.repo}#${cards[0]!.pr}`,
  );

export const prWithoutBranchProblems = (items: Card[]): string[] =>
  items
    .filter((card) => !isClosed(card) && !wasReset(card) && card.pr && !card.branch)
    .map((card) => `${card.id} holds PR ${card.pr} and has no branch`);

/** The invariants that need nothing but the cards, for the card keeper to check after each pass. */
export const cardOnlyInvariantProblems = (items: Card[]): string[] => [
  ...sharedBranchProblems(items),
  ...sharedStoryProblems(items),
  ...sharedPrProblems(items),
];

export interface StoryFact {
  id: string;
  kind: 'local' | 'github';
  card?: string | null;
  repo?: string | null;
  number?: number | null;
}

const hasNoStory = (card: Card): boolean => !card.story;
const slotIsStory = (story: StoryFact, card: Card): boolean => card.story === story.id;
const slotStoryIsGone = (card: Card, byId: Map<string, StoryFact>): boolean =>
  !!card.story && !byId.has(card.story);
const slotStoryNamesCard = (card: Card, byId: Map<string, StoryFact>): boolean =>
  !!card.story && byId.get(card.story)?.card === card.id;

function slotProblems(story: StoryFact, card: Card, byId: Map<string, StoryFact>): string[] {
  if (hasNoStory(card) || slotIsStory(story, card)) {
    return [];
  }
  if (slotStoryIsGone(card, byId) || slotStoryNamesCard(card, byId)) {
    return [];
  }
  return [`story ${story.id} names open card ${card.id}, whose story is ${card.story}`];
}

/** An open card's local story names another card whose own slot holds a different story: the card and story disagree. */
function slotNamesOtherCardProblems(
  card: Card,
  byId: Map<string, StoryFact>,
  cards: Map<string, Card>,
): string[] {
  const story = card.story ? byId.get(card.story) : undefined;
  const other = story?.card;
  const keeper = other && other !== card.id ? cards.get(other) : undefined;
  return keeper && keeper.story !== card.story && story?.kind === 'local'
    ? [`${card.id}'s story ${card.story} names ${other}`]
    : [];
}

function prStoryProblems(story: StoryFact, card: Card): string[] {
  const otherPr = !!card.pr && !!story.number && card.pr !== story.number;
  const otherRepo = !!card.repo && !!story.repo && !sameRepo(card.repo, story.repo);
  return otherPr || otherRepo
    ? [
        `story ${story.id} (${story.repo}#${story.number}) names ${card.id}, which holds ${card.repo}#${card.pr}`,
      ]
    : [];
}

/** (e) A story and its card name each other; a story naming a closed card or none, and a slot story that is gone, are not judged. */
export function storyCardProblems(
  stories: StoryFact[],
  stored: (Card & { story: string | null })[],
  archived: Card[],
): string[] {
  const byId = new Map(stories.map((story) => [story.id, story]));
  const open = new Map(stored.filter((card) => !isClosed(card)).map((card) => [card.id, card]));
  const cards = new Map([...stored, ...archived].map((card) => [card.id, card]));
  const named = stories.filter((story) => story.card);
  const missing = named
    .filter((story) => !cards.has(story.card!))
    .map((story) => `story ${story.id} names ${story.card}, which is not a card`);
  const fromStory = named.flatMap((story) => {
    const card = open.get(story.card!);
    if (!card) {
      return [];
    }
    return story.kind === 'github' ? prStoryProblems(story, card) : slotProblems(story, card, byId);
  });
  const fromCard = [...open.values()].flatMap((card) =>
    slotNamesOtherCardProblems(card, byId, cards),
  );
  return [...missing, ...fromStory, ...fromCard];
}
