/** Building only reads; what a click on the board does is in ADR-11. */
import type { ListeningInput } from '../sessions/listening.ts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { NOTHING_LEARNED } from '@once-upon-a-diff/core/features/cards/learned';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import { boardData } from './build-data.ts';
import { decideColumns, makeCards } from './build-cards.ts';
import { gatherBoard, type BoardState } from './build-gather.ts';

import { addSections } from './build-sections.ts';
import { learnCards, mergeNoticedOf } from './learned.ts';
import type { BuildContext } from './types.ts';
import { addSubagentRows } from './subagents.ts';
import { boardReadyOf, columnProblemsOf } from './column-check.ts';
import { StageClock, type StageTimes } from './clock.ts';

export type { BoardState };

/** A build's answer, with what the Board keeps from it. */
export interface BuiltBoard {
  data: BoardData;
  /** the listening rules' input, for the panel's Start listening (Board.listenSessions) */
  listening: ListeningInput;
  /** `state.seen` as the build leaves it */
  seen: BoardState['seen'];
  /** what the build learned for the card keeper (stages/learned.ts): nothing unless `state.learn` */
  learned: LearnedCards;
  /** invariant (c) on `data` (column-check.ts): what the health reply reports, kept with the board, never on the page */
  columnProblems: string[];
  /** how long each stage took (for the slow-build log line) */
  times: StageTimes;
}

/** No stage touches the Board's caches except through `ctx.facts`; later stages change works and cards in place. */
export async function buildBoard(ctx: BuildContext, state: BoardState): Promise<BuiltBoard> {
  const clock = new StageClock();
  const gathered = await gatherBoard(ctx, state, clock);
  const made = makeCards(ctx, gathered, clock);
  const moved = decideColumns(ctx, gathered, made, clock);
  const sections = await addSections(ctx, gathered, made, clock);
  const data = boardData(ctx, gathered, made, sections);
  clock.mark('labelsAndLanes');
  const { liveFacts, read, storedCards, backlogItems, collected, placed, inputs } = gathered;
  // the subagents nobody registered, as light rows on their session's card or strip entry (subagents.ts)
  await addSubagentRows(ctx, state.liveness, data, [...read.agents, ...read.editors]);
  clock.mark('addSubagentRows');
  const learned = state.learn
    ? {
        ...(await learnCards(ctx, collected.works, placed.learned, storedCards)),
        mergeNoticed: mergeNoticedOf(backlogItems, sections.links),
      }
    : NOTHING_LEARNED;
  clock.mark('learnCards');
  const columnProblems = columnProblemsOf({
    data,
    stored: storedCards,
    agents: liveFacts.agents,
    stories: collected.localStoryList,
    nowMs: ctx.nowMs,
    settings: { repos: ctx.repos, doneHours: ctx.settings.doneHours },
    readyOf: boardReadyOf(ctx, inputs.trees),
    only: { moved: new Set(moved.keys()), launched: placed.launched },
  });
  clock.mark('columnCheck');
  return {
    data,
    listening: sections.listening,
    seen: placed.seen,
    learned,
    columnProblems,
    times: clock.times,
  };
}
