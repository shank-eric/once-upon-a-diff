/** Invariant (c) of ADR-26 on a built board: no git call, no write; the bridge's health reply carries the lines. */
import {
  fileColumnsOf,
  type FileSettings,
} from '@once-upon-a-diff/core/features/cards/card-column';
import { typedPrOf, type FileReadyFacts } from '@once-upon-a-diff/core/features/cards/ready-facts';
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { notLandedElsewhere, UNKNOWN_READY } from '@once-upon-a-diff/state/queues/backlog/ready';
import {
  carriedBy,
  columnAgreementProblems,
  type InvariantCard,
} from '@once-upon-a-diff/state/queues/backlog/board-invariants';
import { isClosed, isListed, waitsOn } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type {
  BoardCard,
  BoardColumn,
  BoardData,
  InboxLocalStory,
} from '@once-upon-a-diff/contracts/types';
import { countsAhead, isAllowedFileDisagreement, isForeignOpenPr } from '../columns/index.ts';
import { isPhased, readyOfCard } from './backlog.ts';
import type { Launched } from './dispatching.ts';
import type { BuildContext } from './types.ts';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';

/** What the board knows of a card that no file holds: the sessions, a session's launched agents, the move past a told commit. */
export interface BoardOnly {
  moved: ReadonlySet<BoardCard>;
  launched: ReadonlyMap<string, Launched>;
}

/** One case where the board card carrying a stored card knows something no file holds, so the files cannot say its column. */
const FILE_BLIND_SPOTS: { why: string; holds: (card: BoardCard, only: BoardOnly) => boolean }[] = [
  { why: 'a live session works on it', holds: (card) => card.sessions.length > 0 },
  { why: 'a session is building for it', holds: (card) => !!card.building },
  {
    why: 'a session launched agents that run',
    holds: (card, only) =>
      card.kind === 'session' && !!only.launched.get(card.id.slice(0, 8))?.running.length,
  },
  { why: 'its branch moved past the told commit', holds: (card, only) => only.moved.has(card) },
  { why: "the open PR is someone else's", holds: (card) => isForeignOpenPr(card.pr) },
  {
    why: 'an open PR of yours has commits not pushed',
    holds: (card) => countsAhead(card.pr, card.ahead),
  },
];

export const isBlindToFiles = (card: BoardCard, only: BoardOnly): boolean =>
  FILE_BLIND_SPOTS.some((spot) => spot.holds(card, only));

/** GitHub's answers the build holds for the card: its branch's PR and the PR number its latest work run typed. */
function answersFor(
  review: BuildContext['facts']['review'],
  item: BacklogItem,
  runs: LedgerAgent[],
) {
  const typedPr = typedPrOf(item, runs);
  return {
    branchPr: item.repo && item.branch ? review.branchPr(item.repo, item.branch) : null,
    typed:
      item.repo && typedPr
        ? notLandedElsewhere(review.info(item.repo, typedPr), item.branch)
        : null,
  };
}

/** The ready facts of a card as the board read them for its phase (GitHub's answers, pushes, the move past the reviewed commit). */
export function boardReadyOf(
  ctx: Pick<BuildContext, 'facts' | 'nowMs'>,
  trees: WorktreeFacts[],
): (item: BacklogItem, runs: LedgerAgent[]) => FileReadyFacts {
  return (item, runs) => {
    const { branchPr, typed } = answersFor(ctx.facts.review, item, runs);
    return {
      facts: readyOfCard(ctx, trees, item, runs) ?? UNKNOWN_READY,
      prNumber: branchPr?.number ?? typed?.number ?? null,
      answeredAt: null,
      unpushed: null,
      merged: isShipped({ pr: typed }) || isShipped({ pr: branchPr }),
    };
  };
}

export function columnProblemsOf(input: {
  data: BoardData;
  stored: BacklogItem[];
  agents: LedgerAgent[];
  stories: InboxLocalStory[];
  nowMs: number;
  settings: FileSettings;
  readyOf: (item: BacklogItem, runs: LedgerAgent[]) => FileReadyFacts;
  only: BoardOnly;
}): string[] {
  const { data, stored, agents, stories, nowMs, settings, readyOf, only } = input;
  const boardCards = data.lanes.flatMap((lane) => lane.cards);
  const blind = new Set(
    boardCards
      .filter((card) => isBlindToFiles(card, only))
      .flatMap((card) => carriedBy(card as unknown as InvariantCard)),
  );
  const listed = stored.filter(isListed);
  const expected = fileColumnsOf({
    settings,
    items: stored,
    cards: listed.filter(
      (item) =>
        !blind.has(item.id) && !isClosed(item) && isPhased(item, agents, !!waitsOn(item, listed)),
    ),
    agents,
    stories,
    nowMs,
    readyOf,
  });
  return columnAgreementProblems({
    cards: boardCards as unknown as InvariantCard[],
    expected,
    allowed: (board, status) =>
      isAllowedFileDisagreement(board as BoardColumn, status as BoardColumn),
  });
}
