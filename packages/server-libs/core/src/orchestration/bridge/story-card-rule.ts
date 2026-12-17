/*
 * Which card an old local story belongs to, for the one-time migration (story-card-migration.ts). The first step that gives exactly
 * one card wins; anything else links nothing and says why. No time is compared and nothing is guessed.
 *   named   exactly one card names the story in its `story` slot, unless that card has no recorded work and another card on its repo
 *           and branch has some and is not dropped, or it is dropped and the storyteller runs that told the story sit on another card
 *   branch  no card names it, and its repo and branch (never a default branch) have exactly one card
 *   teller  several name it: the card of the one storyteller run (a finisher is one) with an outcome that is the story id, if that card is one of them
 *   work    several name it: the only one with recorded work (an attach, a run or a landing) that was not dropped
 * Pure: it reads the cards and runs it is given.
 */
import path from 'node:path';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import { agentId } from '@once-upon-a-diff/terms/ids';
import { repoName } from '@once-upon-a-diff/terms/text';
import { foldAgentEvents, type AgentEvent } from '@once-upon-a-diff/state/records/agents/events';
import { isStoryteller, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import {
  isAttached,
  isDropped,
  isLanded,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

export type LinkStep = 'named' | 'branch' | 'teller' | 'work';

export type Link = { card: string; step: LinkStep } | { why: string };

export const STEP_WORDS: Record<LinkStep, string> = {
  named: 'its one card names it',
  branch: 'the one card on its branch',
  teller: 'the card of the storyteller run whose outcome is its id',
  work: 'the only named card with recorded work',
};

export interface LinkFacts {
  /** every card: stored, done and archived */
  cards: BacklogItem[];
  /** every run, each earlier run of an id too, archived ones included */
  runs: LedgerAgent[];
  /** each storyteller run's card and every outcome its own events recorded (a state event's outcome included) */
  tellers: { card: string; outcomes: string[] }[];
}

/** Each run's outcomes from the raw events (a finish replaces the folded one), keyed `<id>#<index of the run among the id's starts>`. */
function outcomesByRun(events: AgentEvent[]): Map<string, string[]> {
  const started = new Map<string, (string | null)[]>();
  const outcomes = new Map<string, string[]>();
  for (const event of events) {
    const tokens = started.get(event.id) ?? [];
    if (event.op === 'start') {
      started.set(event.id, [...tokens, event.run ?? null]);
      continue;
    }
    const named = event.run ? tokens.lastIndexOf(event.run) : -1;
    const index = named >= 0 ? named : tokens.length - 1;
    if (event.outcome && index >= 0) {
      const key = `${event.id}#${index}`;
      outcomes.set(key, [...(outcomes.get(key) ?? []), event.outcome]);
    }
  }
  return outcomes;
}

/**
 * What the rule reads of the ledger: every run, and each storyteller run's own outcomes. The events are the archive's then the live
 * log's, so a run is told once whichever file holds it; an outcome belongs to the run it was written for, never to a later run of the same name.
 */
export function ledgerFacts(cards: BacklogItem[], events: AgentEvent[]): LinkFacts {
  const outcomes = outcomesByRun(events);
  const agents = foldAgentEvents(events);
  const tellers = agents.flatMap((agent) =>
    [...(agent.earlier ?? []), agent].flatMap((run, index) =>
      isStoryteller(run) && run.card
        ? [
            {
              card: run.card,
              outcomes: outcomes.get(`${agentId(agent.sid, agent.name)}#${index}`) ?? [],
            },
          ]
        : [],
    ),
  );
  return {
    cards,
    runs: agents.flatMap((agent) => [...(agent.earlier ?? []), agent]),
    tellers,
  };
}

/** An outcome that is the story's id as the CLI writes it: the id, `story <id>`, or `fanout <id>: ...`. A mention inside other words is not. */
const toldStory = (outcome: string, id: string): boolean => {
  const text = outcome.trim();
  return (
    text === id ||
    text === `story ${id}` ||
    (text.startsWith(`fanout ${id}`) && [':', undefined].includes(text[`fanout ${id}`.length]))
  );
};

/** The folder a story's `repo_path` names: the repo before `-worktrees/`, else the last folder. */
const repoFolderOf = (repoPath: string | undefined): string | null => {
  if (!repoPath) {
    return null;
  }
  const trees = repoPath.indexOf('-worktrees/');
  return path.basename(trees >= 0 ? repoPath.slice(0, trees) : repoPath) || null;
};

/** Whether a card is in the story's repo: its recorded one, else (a story that records none) the folder its `repo_path` names. */
function inStoryRepo(card: BacklogItem, { repo, repo_path }: StoryMeta): boolean {
  if (repo) {
    return sameRepo(card.repo, repo);
  }
  const folder = repoFolderOf(repo_path);
  return !folder || !card.repo || repoName(card.repo).toLowerCase() === folder.toLowerCase();
}

/** The cards on the story's branch, in its repo; never a default branch, which is not a unit of work. */
const onBranch = (cards: BacklogItem[], meta: StoryMeta): BacklogItem[] =>
  meta.branch && !NON_WORK_BRANCHES.has(meta.branch)
    ? cards.filter((one) => one.branch === meta.branch && inStoryRepo(one, meta))
    : [];

/** The cards of the storyteller runs with an outcome that is this story's id. */
const tellerCards = (id: string, tellers: LinkFacts['tellers']): string[] => [
  ...new Set(
    tellers
      .filter((run) => run.outcomes.some((text) => toldStory(text, id)))
      .map((run) => run.card),
  ),
];

const hasRecordedWork = (card: BacklogItem, runs: LedgerAgent[]): boolean =>
  isAttached(card) || isLanded(card) || runs.some((run) => run.card === card.id);

const ids = (cards: BacklogItem[]): string => cards.map((one) => one.id).join(', ');

const tellerWhy = (told: string[]): string => {
  if (!told.length) {
    return "no storyteller run's outcome is its id";
  }
  return told.length === 1
    ? `the storyteller outcome that is its id names ${told[0]}, which does not name it`
    : `storyteller outcomes that are its id name ${told.length} cards`;
};

function severalNameIt(id: string, named: BacklogItem[], { runs, tellers }: LinkFacts): Link {
  const told = tellerCards(id, tellers);
  if (told.length === 1 && named.some((one) => one.id === told[0])) {
    return { card: told[0], step: 'teller' };
  }
  const worked = named.filter((one) => !isDropped(one) && hasRecordedWork(one, runs));
  if (worked.length === 1) {
    return { card: worked[0].id, step: 'work' };
  }
  return {
    why: `${named.length} cards name it: ${ids(named)}; ${tellerWhy(told)}, and ${worked.length} of them have recorded work and are not dropped`,
  };
}

/** The cards on the same repo and branch as `card` that have recorded work and are not dropped. */
const rivalsWithWork = (card: BacklogItem, { cards, runs }: LinkFacts): BacklogItem[] =>
  card.branch
    ? cards.filter(
        (one) =>
          one.id !== card.id &&
          one.branch === card.branch &&
          (sameRepo(one.repo, card.repo) || (!one.repo && !card.repo)) &&
          !isDropped(one) &&
          hasRecordedWork(one, runs),
      )
    : [];

/** The one card naming the story, unless another card has the work: then nothing is linked and both are named. */
function oneNamesIt(id: string, card: BacklogItem, facts: LinkFacts): Link {
  const rivals = hasRecordedWork(card, facts.runs) ? [] : rivalsWithWork(card, facts);
  if (rivals.length) {
    return {
      why: `${card.id} names it but has no recorded work, and ${ids(rivals)} on the same branch ${rivals.length > 1 ? 'have' : 'has'} some`,
    };
  }
  const told = tellerCards(id, facts.tellers);
  if (isDropped(card) && told.length && !told.includes(card.id)) {
    return {
      why: `${card.id} names it but was dropped, and the storyteller runs that told it sit on ${told.join(', ')}`,
    };
  }
  return { card: card.id, step: 'named' };
}

/** The card a story belongs to by the rule, or why none. `named` is the cards whose story slot names it. */
export function linkOf(id: string, meta: StoryMeta, named: BacklogItem[], facts: LinkFacts): Link {
  if (named.length === 1) {
    return oneNamesIt(id, named[0], facts);
  }
  if (named.length > 1) {
    return severalNameIt(id, named, facts);
  }
  const branchCards = onBranch(facts.cards, meta);
  if (branchCards.length === 1) {
    return { card: branchCards[0].id, step: 'branch' };
  }
  return {
    why: branchCards.length
      ? `no card's story slot names it, and ${branchCards.length} cards are on its branch: ${ids(branchCards)}`
      : "no card's story slot names it",
  };
}
