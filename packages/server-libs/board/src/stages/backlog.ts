/**
 * The Backlog column: open items, and started ones marked onto the work cards they became. A started item is linked to
 * what is working it: worktrees on its branch, sessions, its registered agent, and whether it merged (backlog-links.ts).
 */
import { branchKey, repoKey } from '@once-upon-a-diff/terms/ids';
import { releasedForReview } from '@once-upon-a-diff/core/features/cards/released';
import { checkoutFor, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { repoSettings } from '@once-upon-a-diff/foundation/settings';
import {
  backlogCards,
  cardOnBranch,
  type CardWait,
} from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { agentKey, sameAgentView } from '@once-upon-a-diff/state/queues/backlog/claims';
import {
  cardPhase,
  isWorkRun,
  hasResearchRun,
  namedByRuns,
  runsOf,
  type CardPhase,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import { agentLinks, startedLinks } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import { checkoutsOf } from '../worktrees/checkouts.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type {
  BoardAgent,
  BoardCard,
  BoardSession,
  BoardStartedLinks,
} from '@once-upon-a-diff/contracts/types';
import { isLocalStoryCard } from '../columns.ts';
import { homeOf, NO_HOMES, ridingHomeOf, type Homes } from './homes.ts';
import { forgotten } from './agents.ts';
import type { BuildContext, StoryFacts, Work } from './types.ts';
import { readyFactsFor } from './ready-facts.ts';
import { dirOf } from './worktrees.ts';
import { branchOfWork } from './works.ts';
import { isShipped, shippedAtMs } from '@once-upon-a-diff/terms/shipped';
import {
  isClosed,
  isDropped,
  isLanded,
  isShippedWithin,
  isStarted,
  ridesOnWork,
  shippedAt,
  shippedHours,
  standingOf,
  waitsOn,
  resetAtMs,
} from '@once-upon-a-diff/state/queues/backlog/card-state';

/** A time as the links carry it: ms, or null when it is not known. */
const atOrNull = (when: number): { at: number | null } => ({
  at: Number.isNaN(when) ? null : when,
});

/**
 * Puts each agent whose run names a card on the work or session card of its started item's branch, before the columns are decided
 * (placeCards), so a running, gated or questioning author puts that card where its agent's state says. It changes the
 * cards given. The agent is held out of placeAgents, so this is the one place it appears. `views` is by item id.
 */
export function nestCardAgents(
  items: BacklogItem[],
  cards: BoardCard[],
  views: Map<string, BoardAgent[]>,
  homes: Homes = NO_HOMES,
): void {
  for (const item of items) {
    // a landed or linked item may still be `open` (no `start`): its agents still ride its card
    const card = ridesOnWork(item) ? ridingHomeOf(homes, item, cards) : null;
    for (const view of card ? (views.get(item.id) ?? []) : []) {
      if (card && !card.agents.some((one) => sameAgentView(one, view))) {
        card.agents.push(view);
      }
    }
  }
}

/**
 * A session card that is on a work card (a started item rides on it, or a run of an author, fixer or storyteller does) is
 * Working, not Thinking: `thinking` is set where the sessions are placed, before these join the card, so it is cleared here,
 * before the columns are decided (placeCards). It changes the cards given. A research or helper run on a card is no work.
 */
export function keepWorkWorking(
  items: BacklogItem[],
  cards: BoardCard[],
  homes: Homes = NO_HOMES,
): void {
  const onWork = new Set<BoardCard>();
  for (const item of items) {
    const card = ridesOnWork(item) ? ridingHomeOf(homes, item, cards) : null;
    if (card) {
      onWork.add(card);
    }
  }
  for (const card of cards) {
    if (
      card.kind === 'session' &&
      (onWork.has(card) ||
        card.agents.some((agent) => agent.kind !== 'research' && agent.kind !== 'helper'))
    ) {
      for (const session of card.sessions) {
        delete session.thinking;
      }
    }
  }
}

/** What `markLandedWorks` reads: the backlog, the cards it marks, and what says a card landed. */
export interface MarkLandedOptions {
  items: BacklogItem[];
  cards: BoardCard[];
  nowMs: number;
  stories: Map<string, StoryFacts>;
  agents?: LedgerAgent[];
  homes?: Homes;
  doneHours?: number;
}

/** When a card's work began: its start, or its first run when that was earlier (an adopted card is started late). NaN when unknown. */
function beganAtMs(item: BacklogItem, agents: LedgerAgent[]): number {
  const starts = [
    Date.parse(item.started_at ?? ''),
    ...runsOf(item, agents).map((run) => run.started?.getTime() ?? NaN),
  ].filter((time) => !Number.isNaN(time));
  return starts.length ? Math.min(...starts) : NaN;
}

/** Whether `other` is an open card with a run on the landed card's repo and branch that began after it and before the story was told (a card nobody worked cannot own the story). */
function isNewerOpenCardOn(
  other: BacklogItem,
  landed: BacklogItem,
  builtMs: number,
  agents: LedgerAgent[],
): boolean {
  if (isClosed(other) || other.branch !== landed.branch || !sameRepo(other.repo, landed.repo)) {
    return false;
  }
  if (!runsOf(other, agents).length) {
    return false;
  }
  // a landed card that never recorded a start or a run began at the beginning; an open one never started began when it was added
  const landedBeganMs = beganAtMs(landed, agents);
  const otherBeganMs = beganAtMs(other, agents);
  const otherAtMs = Number.isNaN(otherBeganMs) ? Date.parse(other.added_at) : otherBeganMs;
  return (Number.isNaN(landedBeganMs) || otherAtMs > landedBeganMs) && otherAtMs <= builtMs;
}

/**
 * A card that landed (`backlog done`, with or without a sha; its state may still be `open` if no `start` was written) has
 * finished the local story on its branch's work card, whether or not git can see it (a cherry-pick leaves the story's
 * head in no branch). Before the columns are decided, the work card is marked landed, so it is Done; `board_done_hours` after the
 * landing it is taken off the board, which the approval's APPROVED_DAYS never undoes, unless a session or an unfinished
 * agent is still on it, or one that ended after the landing within it (then it stays, without the story). A forgotten
 * agent (silent past STALE_MS) is not unfinished. It changes `cards`. The story must be the card's own: one told before the
 * card started or after it landed (or approved after) is another piece of work on the branch; a card's own runs count as its
 * start too, so a story told after the card's first run began is its own even where `started_at` was stamped later (an adopted
 * card). A card with a PR follows its PR, and a session card has no story.
 */
export function markLandedWorks({
  items,
  cards,
  nowMs,
  stories,
  agents = [],
  homes = NO_HOMES,
  doneHours = shippedHours(),
}: MarkLandedOptions): void {
  const silent = new Set(agents.filter((agent) => forgotten(agent, nowMs)).map(agentKey));
  for (const item of items) {
    if (isDropped(item) || !item.branch || !isLanded(item)) {
      continue;
    }
    const found = homeOf(homes, item.id, item, cards);
    if (!found || !cards.includes(found) || found.kind !== 'work' || !isLocalStoryCard(found)) {
      continue;
    }
    // the card as it is, not as narrowed: a long-landed one loses its story below
    const card: BoardCard = found;
    const { story } = found;
    const landedMs = shippedAt(item, undefined, NaN) ?? NaN;
    const builtMs = Date.parse(stories.get(story.id)?.built_at ?? '');
    const approvedMs = Date.parse(story.approved_at ?? '');
    const beganMs = beganAtMs(item, agents);
    if (builtMs > landedMs || approvedMs > landedMs || builtMs < beganMs) {
      continue;
    }
    // a newer open card on the branch that began before the story was told: the story is its work, not this landed card's
    if (items.some((other) => isNewerOpenCardOn(other, item, builtMs, agents))) {
      continue;
    }
    if (isShippedWithin(landedMs, nowMs, doneHours)) {
      card.landed = { card: item.id, at: item.landed_at ?? '' };
    } else if (
      card.sessions.length ||
      card.agents.some((agent) => {
        const endedMs = Date.parse(agent.ended_at ?? '');
        // a run parked in review on a landed card is over (landing finishes it now; older cards still carry theirs): it keeps nothing on the board
        return runIsOpen(agent)
          ? !silent.has(agent.key) && !agent.review
          : endedMs > landedMs && isShippedWithin(endedMs, nowMs, doneHours);
      })
    ) {
      card.story = null;
    } else {
      cards.splice(cards.indexOf(card), 1);
    }
  }
}

/**
 * A someday or reopened card (`backlog reopen`) is not working a local story told before its latest mark (`reset_at`; a hold is
 * not one: an on hold card keeps its work): that story is not the card's work, so it does not put the card in Ready. The work card on the
 * card's branch loses that story (and is taken off the board when nothing else is on it), which leaves the card in Backlog. A
 * story told after the mark counts as usual. The branch is the item's, or one its runs registered (a reopen forgets the branch a
 * start set). A card with a PR follows its PR, and a landed card is markLandedWorks's. It changes `cards`.
 */
export function ignoreStoriesBeforeResetAt(
  items: BacklogItem[],
  cards: BoardCard[],
  stories: Map<string, StoryFacts>,
  agents: LedgerAgent[] = [],
  homes: Homes = NO_HOMES,
): void {
  for (const item of items) {
    const sinceMs = resetAtMs(item);
    if (isClosed(item) || Number.isNaN(sinceMs)) {
      continue;
    }
    // the card's own home by id; each run's registered branch is another place, found by its branch
    const runPlaces = runsOf(item, agents).map((run) => ({
      branch: run.branch ?? null,
      repo: run.repo ?? item.repo,
    }));
    const candidates = [
      item.branch ? homeOf(homes, item.id, item, cards) : undefined,
      ...runPlaces.filter((place) => place.branch).map((place) => cardOnBranch(place, cards)),
    ];
    for (const found of candidates) {
      if (!found || !cards.includes(found) || found.kind !== 'work' || !isLocalStoryCard(found)) {
        continue;
      }
      const card: BoardCard = found;
      if (Date.parse(stories.get(found.story.id)?.built_at ?? '') >= sinceMs) {
        continue;
      }
      if (card.sessions.length || card.agents.length) {
        card.story = null;
      } else {
        cards.splice(cards.indexOf(card), 1);
      }
    }
  }
}

/** What a started item is linked against. */
export interface BoardLinkFacts {
  items: BacklogItem[];
  live: LiveSession[];
  agents: LedgerAgent[];
  works: Map<string, Work>;
  /** the newest local story's checkout for each repo and branch */
  localCheckouts: Map<string, { story: string; checkout: string }>;
  repoBySession: Map<string, string | null>;
  sessionViews: Map<string, BoardSession>;
  /** the checkouts the board has seen (`BuildInputs.seenCheckouts`) */
  seenCheckouts: string[];
}

/**
 * What is working each started item, and each open item a run names: its worktrees (looked up per repo, every checkout the board can learn of), the
 * sessions in them, its agent, and whether its branch merged. Keyed by item id; an item nothing is found for has none.
 */
export async function readBacklogLinks(
  ctx: BuildContext,
  {
    items: backlogItems,
    live,
    agents,
    works,
    localCheckouts,
    repoBySession,
    sessionViews,
    seenCheckouts,
  }: BoardLinkFacts,
): Promise<Map<string, BoardStartedLinks>> {
  const { nowMs } = ctx;
  const startedItems = backlogItems.filter((item) => item.state === 'started' && item.branch);
  const wanted = startedItems;
  const treesByRepo = new Map<string, Worktree[]>();
  await Promise.all(
    [...new Set(wanted.flatMap((item) => (item.repo ? [repoKey(item.repo)] : [])))].map(
      async (key) => {
        const repo = wanted.find((item) => item.repo && repoKey(item.repo) === key)?.repo as string;
        // every checkout of the repo the board can learn of (checkouts.ts); checkout_dirs only when none turns up
        const dirs = new Set<string>(
          await checkoutsOf(repo, {
            sessionDirs: live
              .filter((session) => sameRepo(repoBySession.get(session.session), repo))
              .map((session) => session.cwd),
            agentTasks: agents
              .filter(
                (agent) =>
                  runIsOpen(agent) ||
                  (agent.ended?.getTime() ?? 0) >= nowMs - ctx.settings.doneHours * 3600 * 1000,
              )
              .map((agent) => agent.task),
            seenDirs: [
              ...seenCheckouts,
              ...[...localCheckouts.values()].map((found) => found.checkout),
            ],
            dirOf,
            repoOf: (dir) => ctx.facts.git.repoOf(dir),
            fallback: () => checkoutFor(ctx.home, repo),
          }),
        );
        const seenPaths = new Set<string>();
        const list: Worktree[] = [];
        for (const dir of await Promise.all(
          [...dirs].map((one) => ctx.facts.git.worktreesOf(one, nowMs)),
        )) {
          for (const tree of dir) {
            if (!seenPaths.has(tree.path)) {
              seenPaths.add(tree.path);
              list.push(tree);
            }
          }
        }
        treesByRepo.set(key, list);
      },
    ),
  );
  const worked: BacklogItem[] = [...startedItems];
  const landedBranches = new Map<string, { at: number | null }>();
  await Promise.all(
    worked.map(async (item) => {
      const landed = await ctx.facts.git.mergedLocally(
        treesByRepo.get(repoKey(item.repo)) ?? [],
        item.branch as string,
        nowMs,
      );
      if (landed) {
        landedBranches.set(branchKey(item.repo, item.branch as string), landed);
      }
    }),
  );
  const mergedWorks = [...works.values()].filter((work) => work.mergedAt);
  const linkFacts = {
    worktrees: treesByRepo,
    sessions: [...sessionViews.values()].map((view) => ({
      id: view.id,
      title: view.title,
      cwd: view.cwd,
      repo: repoBySession.get(view.id) ?? null,
      branch: view.branch,
    })),
    agents,
    merged: (repo: string | null, branch: string) => {
      const landed = landedBranches.get(branchKey(repo, branch));
      if (landed) {
        return landed;
      }
      const mergedWork = mergedWorks.find(
        (work) =>
          work.repo &&
          repo &&
          sameRepo(work.repo, repo) &&
          branchOfWork(ctx.facts.review, work) === branch,
      );
      if (mergedWork) {
        return atOrNull(shippedAtMs(mergedWork.mergedAt));
      }
      const tree = treesByRepo.get(repoKey(repo))?.find((one) => one.branch === branch);
      if (repo && tree) {
        ctx.facts.review.kickBranch(repo, branch, tree.path, nowMs);
      }
      const found = repo ? ctx.facts.review.branchPr(repo, branch) : null;
      if (!found || !isShipped({ pr: found })) {
        return null;
      }
      return atOrNull(shippedAtMs(found.merged_at));
    },
  };
  const links = new Map<string, BoardStartedLinks>();
  for (const item of worked) {
    const found = startedLinks(item, linkFacts);
    if (found) {
      links.set(item.id, found);
    }
  }
  // an open item a run names is linked by the agent alone (a branch comes with a `start`)
  for (const item of backlogItems) {
    const found = item.state === 'open' ? agentLinks(item, linkFacts) : null;
    if (found) {
      links.set(item.id, found);
    }
  }
  return links;
}

/** What the Backlog's cards read besides the items. */
export interface AssignFacts {
  /** what the worktree scanner has: whether a built card's branch is pushed (ready.ts) */
  trees?: WorktreeFacts[];
}

/** What `addBacklogCards` reads: the build, the cards so far, the backlog and what is known of it. */
export interface AddBacklogCardsOptions {
  ctx: BuildContext;
  cards: BoardCard[];
  backlogItems: BacklogItem[];
  links: Map<string, BoardStartedLinks>;
  facts: AssignFacts;
  views?: Map<string, BoardAgent[]>;
  agents?: LedgerAgent[];
  homes?: Homes;
  /** every story's facts by id, for the time a story was told */
  stories?: Map<string, StoryFacts>;
}

/**
 * The work card an open card is the work of, when its branch's local story was told after the card was added: the card's own story,
 * so it rides there (Ready, with the story link) instead of showing apart. A held, set-aside or reopened card stays on its own.
 */
function toldAfterAdded(
  item: BacklogItem,
  home: BoardCard | undefined,
  stories: Map<string, StoryFacts>,
): BoardCard | undefined {
  if (!home || standingOf(item) !== 'open') {
    return undefined;
  }
  if (!Number.isNaN(resetAtMs(item)) || !isLocalStoryCard(home)) {
    return undefined;
  }
  const builtMs = Date.parse(stories.get(home.story.id)?.built_at ?? '');
  return builtMs >= Date.parse(item.added_at) ? home : undefined;
}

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
  for (const item of backlogItems) {
    // a card that a work run names is read by its runs; one no run names is a started or pending card
    const waitsStarted = waits.has(item.id) && isStarted(item);
    if (
      !isDropped(item) &&
      (namedByRuns(item, agents) || hasResearchRun(item, agents) || waitsStarted)
    ) {
      const runs = runsOf(item, agents);
      // a built card's PR and push facts (row 6); the PR number its latest work run typed counts once GitHub answered for it
      const latestWork = [...runs].reverse().find((run) => isWorkRun(run));
      const typedPr = latestWork?.result?.pr;
      const ready = item.branch
        ? readyFactsFor(
            ctx.facts.review,
            { repo: item.repo ?? null, branch: item.branch, typedPr },
            trees,
            nowMs,
            { commit: latestWork?.result?.commit, movedPast: ctx.facts.looks.movedPast },
          )
        : undefined;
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

/**
 * The backlog's cards: an open item is a card in Backlog, a started one is marked
 * onto the card of its branch (`from_backlog`, which changes the card given) or is a card of its own while it is worked
 * or done. Returns the new cards, to go after the others.
 */
export function addBacklogCards({
  ctx,
  cards,
  backlogItems,
  links,
  facts: { trees = [] },
  views = new Map(),
  agents = [],
  homes = NO_HOMES,
  stories = new Map(),
}: AddBacklogCardsOptions): BoardCard[] {
  const { nowMs } = ctx;
  const { phases, waits } = cardPhasesReleased({
    ctx,
    backlogItems,
    agents,
    trees,
    homeCard: (item) => homeOf(homes, item.id, item, cards),
  });
  const added = backlogCards(backlogItems, cards, nowMs, {
    links,
    views,
    phases,
    homeOf: (item) => ridingHomeOf(homes, item, cards),
    ownHomeOf: (item) => toldAfterAdded(item, homes.byCard.get(item.id), stories),
    waits,
    doneHours: ctx.settings.doneHours,
  });
  return added;
}
