/**
 * The agent board's data, built in stages. A card is a unit of work: a branch or PR, with the Claude Code sessions and registered agents
 * working on it inside. Sessions that are not on a branch of their own (the default branch, no repo) are cards of their
 * own. Building it only reads; what a click on the board does to other tools is in ADR-11. The sources:
 *
 *   <sessions dir>/<pid>.json   Claude Code's live-session registry: {pid, sessionId, cwd, name, status, statusUpdatedAt,
 *                               procStart}. A file counts only while its pid is alive (and, when `ps` can say, started
 *                               when procStart says, so a reused pid doesn't revive it). A session's branch is its
 *                               checkout's current one (`git rev-parse`).
 *   a status source             the terminal's richer status (sources.ts)
 *   the agent registry          the background agents (agents.jsonl, ledger/read.ts)
 *   PR stories                  the built stories (review/story-lists.ts): each is a PR, with its branch, and whether you have
 *                               reviewed it. Merged ones stay a day, as Done.
 *   local stories               a branch's story before any PR (`once-upon local`): on a card of that repo and branch (a
 *                               branch-only card when nothing else is there, while it waits for review), as its story
 *                               when the branch has no PR story, with the same Ready and Back to you rules
 *   GitHub, through AutoReview  per PR: approvals, merge state, checks, new comments (review/github-watcher.ts). It is asked in
 *                               the background and the board reads what it has, so a poll never waits for GitHub. A
 *                               session's branch without a story is looked up the same way.
 *   <projects dir>              each session's transcript, to tell a session with no prompt yet (blank-sessions.ts): those are a
 *                               strip in the Idle lane, not cards; and for its title when the tab's name says nothing
 *                               (titles.ts)
 *   <home>/statusline/          each session's context use and the usage limits, as a status line script copies them
 *                               (statusline.ts)
 *
 * The board shows your own work: sessions on this Mac, and PRs you authored (isShown). Columns follow the work to
 * merge (columns/index.ts). A lane is keyed by the repo's owner/name (else the folder's name) and labeled by the short name unless two lanes share it: the page puts a lane's label right above its
 * cards inside each column. Sessions share a card only on the same live branch (a PR still open, or a story); any other
 * session is a card of its own, titled by the session. An agent is a card of its own, on its own lane (its registered
 * repo's, else its parent's), with a "from <parent session>" link, only while it is running or waiting; a finished one has no
 * card. It is nested inside the card its run names (`--card`), and never by what its task says.
 */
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

/**
 * The stages, in order: the live sessions; the works (PRs, branches and local stories); what else is known of the
 * sessions; where each session goes; the cards; the agents; the columns; who listens; the Backlog; the worktrees; the
 * lanes. Each stage is a function in its own file taking what it needs, and none of them touches the Board's caches
 * except through `ctx.facts` (a copy of what they know: stories, GitHub, git, the worktree scan and the live sessions). The few that change what an earlier stage returned (`works`, `cards`) say so.
 */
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
