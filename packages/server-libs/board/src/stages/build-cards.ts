/** The middle stages of a build: the cards of the works and sessions, the agents on them, and the columns. */
import { carriedKeys } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { BoardCard, BoardAgent } from '@once-upon-a-diff/contracts/types';
import { runViews } from './agents.ts';
import { placeAgents } from './place-agents.ts';
import { keepWorkWorking, markLandedWorks, nestCardAgents } from './backlog.ts';
import { buildCards, placeCards } from './cards.ts';
import type { StageClock } from './clock.ts';
import { listClaimedSessions } from './claimed.ts';
import { editorsOf } from './editors.ts';
import { cardHomes } from './homes.ts';
import { movedCards } from './moved.ts';
import type { Gathered } from './build-gather.ts';
import type { BuildContext, StoryFacts } from './types.ts';
import { assignCards } from './works.ts';

export interface CardsMade {
  cards: BoardCard[];
  views: Map<string, BoardAgent[]>;
  editing: ReturnType<typeof editorsOf>;
  homes: ReturnType<typeof cardHomes>;
}

export function makeCards(ctx: BuildContext, gathered: Gathered, clock: StageClock): CardsMade {
  const { nowMs } = ctx;
  const { read, liveFacts, storedCards, backlogItems, collected, cardFacts, placed, inputs } =
    gathered;
  const { live, agents } = liveFacts;
  const { trees } = inputs;
  // the works the sessions started are on their stored cards too (a work a session found has no card id until now)
  assignCards(collected.works, storedCards, ctx.facts.review);
  // cards for the works: PR details from what GitHub last said
  const cards = buildCards(ctx, cardFacts, collected.works, placed.sessionCards);
  clock.mark('buildCards');
  // where each stored card is shown, so the stages below join a card to its work, session and agents by its id (homes.ts)
  const homes = cardHomes(collected.works, cards, placed.joinedCards, storedCards);
  // an agent whose run names a card that exists is that card's (phase/index.ts)
  const held = carriedKeys(backlogItems, agents);
  // the editors, and which agent each controls: by the session an agent was launched from (editors.ts)
  const editing = editorsOf({
    editors: read.editors,
    agents,
    live,
    canFocus: (session) => read.known.get(session)?.tab === true,
    nowMs,
  });
  const views = runViews(backlogItems, agents, nowMs, editing.editorOf);
  clock.mark('editorsAndRunViews');
  // agents: nested in the card their registered repo, branch, PR or card point to, else a card of their own on their own lane
  cards.push(
    ...placeAgents(ctx, cards, {
      agents,
      pin: placed.pin,
      editorViews: placed.editorViews,
      held,
      items: backlogItems,
      stored: storedCards,
      editorOf: editing.editorOf,
      homes,
      // with the scanner off its facts are not kept up, so no author waits on a merge state read from them
      trees,
    }),
  );
  clock.mark('placeAgents');
  return { cards, views, editing, homes };
}

export function decideColumns(
  ctx: BuildContext,
  gathered: Gathered,
  { cards, views, homes }: CardsMade,
  clock: StageClock,
): ReturnType<typeof movedCards> {
  const { nowMs } = ctx;
  const { liveFacts, backlogItems, collected, placed, inputs } = gathered;
  const { agents } = liveFacts;
  const { works, stories, localStoryList } = collected;
  // an agent whose run names a card goes on its branch's card now, so its state counts when the columns are decided
  nestCardAgents(backlogItems, cards, views, homes);
  keepWorkWorking(backlogItems, cards, homes);
  const byStory = new Map<string, StoryFacts>(
    [...stories, ...localStoryList].map((story) => [story.id, story]),
  );
  markLandedWorks({
    items: backlogItems,
    cards,
    nowMs,
    agents,
    homes,
    doneHours: ctx.settings.doneHours,
  });
  // after the last stage that can drop or empty a card
  listClaimedSessions({ ctx, homes, works }, placed.claimed, cards);
  // the columns, now that every card has its sessions and agents; a Ready card whose branch moved past its story is Working
  const moved = movedCards({
    cards,
    toldHeads: collected.toldHeads,
    trees: inputs.trees,
    tipOf: ctx.facts.looks.tipOf,
    movedPast: ctx.facts.looks.movedPast,
    agents,
    homes,
    items: backlogItems,
    nowMs,
  });
  placeCards(cards, byStory, moved, placed.launched);
  clock.mark('placeCards');
  return moved;
}
