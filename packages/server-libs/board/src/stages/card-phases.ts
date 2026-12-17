import { typedPrOf } from '@once-upon-a-diff/core/features/cards/ready-facts';
import { releasedForReview } from '@once-upon-a-diff/core/features/cards/released';
import { repoSettings } from '@once-upon-a-diff/foundation/settings';
import type { CardWait } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import {
  cardPhase,
  isWorkRun,
  hasResearchRun,
  namedByRuns,
  runsOf,
  type CardPhase,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import type { BuildContext } from './types.ts';
import { readyFactsFor } from './ready-facts.ts';
import type { ReadyFacts } from '@once-upon-a-diff/state/queues/backlog/ready';
import { isDropped, isStarted, waitsOn } from '@once-upon-a-diff/state/queues/backlog/cards/state';

/** What `cardPhases` reads: the build, the listed cards, the agents as the board shows them and the worktrees. */
export interface CardPhasesOptions {
  ctx: Pick<BuildContext, 'nowMs' | 'settings' | 'repos' | 'facts'>;
  /** the listed cards (`isListed`): the ones a person added */
  backlogItems: BacklogItem[];
  /** the registered runs after the build's own ending of gone and dead ones (`readLive`), standing helpers left out */
  agents: LedgerAgent[];
  trees: WorktreeFacts[];
  /** the open cards released for review (`releasedBases`): their children are not held, and cannot ship until they land */
  released?: ReadonlySet<string>;
}

/**
 * The ids of the open backlog cards released for review (`releasedForReview`, core: the reading `card status` shares): the card each
 * rides on says so (its local story approved at its head, Ready to ship, or an approving PR review), or its own phase is Ready to
 * ship (`phases`: a backlog-only base has no card to ask before `backlogCards`).
 */
export function releasedIds(
  items: BacklogItem[],
  homeOf: (item: BacklogItem) => BoardCard | undefined,
  phases: ReadonlyMap<string, CardPhase | null> = new Map(),
): Set<string> {
  return releasedForReview(items, {
    approvedStory: (item) => !!homeOf(item)?.story?.approved_at,
    readyToShip: (item) =>
      homeOf(item)?.column === 'ship' || phases.get(item.id)?.column === 'ship',
    prApproved: (item) => homeOf(item)?.pr?.review === 'approved',
  });
}

/** A card that a work run names is read by its runs, as is a started one that waits; one no run names is a started or pending card, which has no phase. */
export function isPhased(item: BacklogItem, agents: LedgerAgent[], waits: boolean): boolean {
  return (
    !isDropped(item) &&
    (namedByRuns(item, agents) || hasResearchRun(item, agents) || (waits && isStarted(item)))
  );
}

/** The card's latest work run: the PR number it typed counts once GitHub answered for it, and its commit is the one the story was told over. */
export const latestWorkOf = (runs: LedgerAgent[]): LedgerAgent | undefined =>
  [...runs].reverse().find((run) => isWorkRun(run));

/** A built card's PR and push facts (row 6) as the board reads them: GitHub's answers, the checkout's pushes and the moved-past fact. */
export function readyOfCard(
  ctx: Pick<BuildContext, 'facts' | 'nowMs'>,
  trees: WorktreeFacts[],
  item: BacklogItem,
  runs: LedgerAgent[],
): ReadyFacts | undefined {
  if (!item.branch) {
    return undefined;
  }
  const latestWork = latestWorkOf(runs);
  return readyFactsFor(
    ctx.facts.review,
    {
      repo: item.repo ?? null,
      branch: item.branch,
      typedPr: typedPrOf(item, runs),
      reviewed: {
        commit: latestWork?.result?.commit,
        tipOf: ctx.facts.looks.tipOf,
        movedPast: ctx.facts.looks.movedPast,
      },
    },
    trees,
    ctx.nowMs,
  );
}

function waitsOfItems(
  backlogItems: BacklogItem[],
  released: ReadonlySet<string>,
): Map<string, CardWait> {
  const waits = new Map<string, CardWait>();
  for (const item of backlogItems) {
    const other = waitsOn(item, backlogItems);
    if (other && !isDropped(item)) {
      waits.set(item.id, {
        id: other.id,
        title: other.title,
        ...(released.has(other.id) ? { released: true as const } : {}),
      });
    }
  }
  return waits;
}

/**
 * Each card's phase from its runs (`cardPhase`), with the facts the board gives it: the PR and push facts of a built card (row 6), the
 * repo's `skips_review`, whether the card waits on another, the Done hour. Only a card a work run names, or a started one with a wait
 * mark (planner or helper runs only: the row `card status` reads), has an entry (null: the card is off the board); a dropped card has
 * none. Also returns the wait marks, the second thing `backlogCards` reads. The one place that gathers these facts: the board's
 * Backlog stage and the agreement test over the board worlds (bridge/test/board-snapshot.test.ts) both call it.
 */
export function cardPhases({
  ctx,
  backlogItems,
  agents,
  trees,
  released = new Set(),
}: CardPhasesOptions): {
  phases: Map<string, CardPhase | null>;
  waits: Map<string, CardWait>;
} {
  const { nowMs } = ctx;
  const phases = new Map<string, CardPhase | null>();
  const waits = waitsOfItems(backlogItems, released);
  for (const item of backlogItems) {
    if (isPhased(item, agents, waits.has(item.id))) {
      const runs = runsOf(item, agents);
      const ready = readyOfCard(ctx, trees, item, runs);
      const phase = cardPhase(item, runs, nowMs, {
        ready,
        skipsReview: !!repoSettings(ctx, item.repo).skips_review,
        waits: !!waits.get(item.id) && !waits.get(item.id)?.released,
        doneHours: ctx.settings.doneHours,
      });
      if (phase !== undefined) {
        phases.set(item.id, phase);
      }
    }
  }
  return { phases, waits };
}

/**
 * `cardPhases` with the releases read (`releasedIds`): the phases once with the cards released by their home card, then again with
 * the children freed by a base whose own phase is Ready to ship. The board's Backlog stage and the agreement test both call it.
 */
export function cardPhasesReleased({
  homeCard,
  ...options
}: Omit<CardPhasesOptions, 'released'> & {
  homeCard: (item: BacklogItem) => BoardCard | undefined;
}): ReturnType<typeof cardPhases> {
  const byCards = releasedIds(options.backlogItems, homeCard);
  const first = cardPhases({ ...options, released: byCards });
  const released = releasedIds(options.backlogItems, homeCard, first.phases);
  return released.size === byCards.size ? first : cardPhases({ ...options, released });
}
