/** Backlog items turned into board cards: where each item sits, and which work card it rides on. */
import { isOpenRunState } from '@once-upon-a-diff/terms/run-states';
import { canonicalRepo } from '@once-upon-a-diff/terms/ids';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { sameAgentView } from '../claims.ts';
import {
  isClosed,
  isDropped,
  isLanded,
  isOnHold,
  isOpenState,
  isSomeday,
  isShippedPast,
  isStarted,
  ridesOnWork,
  shippedAt,
  shippedHours,
  yieldsToDraftPr,
} from '../card-state.ts';
import type { CardPhase } from '../phase.ts';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BoardAgent, BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '../types.ts';

/** The line a card shows for starting an item, to paste into a session. */
export const startLine = (item: Pick<BacklogItem, 'id' | 'branch'>): string =>
  `once-upon backlog start ${item.id} --branch ${item.branch || '<branch>'}`;

const lane = (repo: string | null) => canonicalRepo(repo) ?? 'General';

/**
 * The card a started item rides on: the work card of its PR (by number, so a PR whose head was renamed keeps its card), else the work
 * card for its repo and branch, else a session card on it (a session on a new branch with no PR or story yet).
 */
export function cardOnBranch(
  item: Pick<BacklogItem, 'branch' | 'repo'> & Partial<Pick<BacklogItem, 'pr'>>,
  cards: BoardCard[],
): BoardCard | undefined {
  const ofPr =
    item.pr && item.repo
      ? cards.find(
          (card) =>
            card.kind === 'work' && card.pr?.number === item.pr && sameRepo(card.repo, item.repo),
        )
      : undefined;
  if (ofPr) {
    return ofPr;
  }
  const onBranch = (card: BoardCard, kind: BoardCard['kind']) =>
    card.kind === kind &&
    card.branch === item.branch &&
    (item.repo ? sameRepo(card.repo, item.repo) : !card.repo);
  return (
    cards.find((card) => onBranch(card, 'work')) ?? cards.find((card) => onBranch(card, 'session'))
  );
}

/** A started item that rides on a card: the card carries its "from backlog" mark and its runs' views, and a work card with no PR or story is titled by the item. */
export function mergeIntoWork(
  work: BoardCard,
  item: Pick<BacklogItem, 'id' | 'title' | 'state' | 'landed_at' | 'hold'>,
  views: BoardAgent[],
): void {
  work.from_backlog = [
    ...(work.from_backlog ?? []),
    { id: item.id, title: item.title, ...holdState(item) },
  ];
  for (const view of views) {
    if (!work.agents.some((one) => sameAgentView(one, view))) {
      work.agents.push(view);
    }
  }
  if (work.kind === 'work' && !work.pr && !work.story) {
    work.title = item.title;
  }
}

/** Where a backlog item sits on the board: its column, since when, and what the runs said of it. */
interface Placement {
  column: BoardCard['column'];
  since: string | null;
  tried: boolean;
  outside: CardPhase['outside'];
  findings: CardPhase['findings'];
}

/** The place a card's runs put it (cardPhase): Working while the author runs, Agent checks at a plan stop, Waiting at a question, then by what it produced. */
function placeByPhase(item: BacklogItem, placed: CardPhase): Placement {
  let since: string | null = item.started_at ?? item.added_at ?? null;
  if (placed.column === 'backlog') {
    since = item.added_at || null;
  } else if (placed.when !== null) {
    since = new Date(placed.when).toISOString();
  }
  return {
    column: placed.column,
    since,
    tried: placed.tried,
    outside: placed.outside,
    findings: placed.findings,
  };
}

/** The place the runs give an item; null when the runs leave it out of the board. */
function placeByRuns(
  item: BacklogItem,
  link: BoardStartedLinks | undefined,
  phases: Map<string, CardPhase | null>,
): Placement | null {
  if (phases.has(item.id) && !(isStarted(item) && (link?.merged || isLanded(item)))) {
    const placed = phases.get(item.id);
    return placed ? placeByPhase(item, placed) : null;
  }
  return {
    column: 'backlog',
    since: item.added_at || null,
    tried: false,
    outside: undefined,
    findings: undefined,
  };
}

/**
 * The place of a started item: Done (for `board_done_hours`) once its work landed or merged, else the place its runs gave it;
 * null when it is gone. Landed (`done`, a local deploy) is Done at that time, merged at its merge time, and a merge with no
 * time at the time we noticed it (`shippedAt`).
 */
function placeStarted(
  item: BacklogItem,
  link: BoardStartedLinks | undefined,
  place: Placement,
  nowMs: number,
  doneHours: number,
): Placement | null {
  const shippedMs = shippedAt(item, link, nowMs);
  if (shippedMs === null) {
    return place;
  }
  if (isShippedPast(shippedMs, nowMs, doneHours)) {
    return null;
  }
  return {
    ...place,
    column: 'done',
    tried: false,
    since: new Date(shippedMs).toISOString(),
  };
}

/** Whether a run keeps a held card in its column: open, and not just parked on a story review. */
export const keepsColumn = (run: { state: string; review?: boolean }): boolean =>
  isOpenRunState(run.state) && !run.review;

/**
 * The `on_hold` mark of the board card an on hold item sits on: its reason and when. None while a run on the card is live
 * (it stays in its column until that run ends, then moves to the On hold column). A run parked on your story review (`review`) is
 * waiting on you, not working: it does not keep the card out of On hold.
 */
function onHoldMark(
  item: BacklogItem,
  views: BoardAgent[],
): { on_hold?: NonNullable<BoardCard['on_hold']> } {
  if (!isOnHold(item) || views.some(keepsColumn)) {
    return {};
  }
  return { on_hold: { reason: item.hold_reason ?? null, at: item.hold_at ?? null } };
}

/** The column a held card sits in: On hold, with its reason (`onHoldMark`). */
const HOLD_COLUMN: BoardCard['column'] = 'hold';

/** The card an item waits for (`backlog after`); `released` when that card is released for review, so this one is not held and only shipping waits. */
export type CardWait = NonNullable<NonNullable<BoardCard['backlog']>['waits_for']>;

/**
 * Whether a card whose item waits for another card is On hold, and whether its story is ready to read: built and checked (phase row 5a),
 * or parked on your story review (row 1, Ready) with the base still open. A card with a critic owed (also one parked on its story), a run or an error is not (an agent has work).
 */
function holdsForBase(phase: CardPhase | null | undefined): { story: boolean } | null {
  if (phase?.row === '5a') {
    return { story: false };
  }
  return phase?.row === '1' && phase.column === 'ready' && !phase.criticOwed
    ? { story: true }
    : null;
}

/** What the Hold / Release button needs of an item: on hold, or one `backlog hold` takes (a closed card has none). */
function holdState(item: Pick<BacklogItem, 'state' | 'landed_at' | 'hold'>): {
  hold?: 'on' | 'off';
} {
  if (isClosed(item)) {
    return {};
  }
  return { hold: isOnHold(item) ? 'on' : 'off' };
}

function backlogCardOf(
  item: BacklogItem,
  facts: {
    original: BacklogItem;
    derived: boolean;
    link: BoardStartedLinks | undefined;
    views: BoardAgent[];
    waits?: CardWait;
  },
  place: Placement,
  phases: Map<string, CardPhase | null>,
): BoardCard {
  const { original, derived, link, views, waits } = facts;
  const { since, tried, outside, findings } = place;
  // the runs' own place decided already (a card the merge or a landing moved to Backlog or Done keeps it)
  const phased = place.column !== 'backlog' && place.column !== 'done';
  const forBase = waits && !waits.released && phased ? holdsForBase(phases.get(item.id)) : null;
  const marked = onHoldMark(item, views);
  const column = marked.on_hold || forBase ? HOLD_COLUMN : place.column;
  return {
    id: `backlog:${item.id}`,
    kind: 'backlog',
    title: item.title,
    repo: item.repo,
    branch: item.branch,
    lane: lane(item.repo),
    column,
    detail: item.note,
    since,
    pr: null,
    story: null,
    building: null,
    sessions: [],
    // a started card no work run names keeps its other runs (a critic, a helper) in view; a card sent back or parked shows none
    agents:
      place.column === 'backlog' && (item.state !== 'started' || phases.has(item.id)) ? [] : views,
    parent: null,
    focus_session: null,
    can_focus: false,
    listening: null,
    build: null,
    ...(outside && hasRepoAndBranch(item) && column === 'working'
      ? {
          outside: { sha: outside.tip, branch: item.branch, repo: item.repo, path: outside.path },
        }
      : {}),
    ...(findings && wearsFindingsTag(column) ? { findings } : {}),
    ...marked,
    ...(forBase?.story && !marked.on_hold ? { story_ready: true as const } : {}),
    backlog: {
      id: item.id,
      added_by: item.added_by,
      started:
        item.state === 'started'
          ? {
              branch: item.branch,
              at: item.started_at,
              on: null,
              links: link ?? null,
            }
          : null,
      ...(isSomeday(item) && item.state === 'open' && column === 'backlog'
        ? { someday: true as const }
        : {}),
      ...holdState(item),
      start_line: startLine(item),
      // an open item whose run is in the registry: what is working it, or who tried it
      agent: original.state === 'open' && !derived && link?.agent ? { links: link, tried } : null,
      ...(waits ? { waits_for: waits } : {}),
    },
  };
}

/**
 * The card an item that rides on work (`ridesOnWork`) sits on: for a started or landed one, `cardOnBranch`. An open one that only
 * has a PR sits on that PR's own work card, never on whatever else is on its branch: a PR that closed shows no card, and its branch
 * may be reused by another PR or a session. A reopened or someday card with a draft PR rides on nothing: it is a card of its own.
 */
export function cardRiddenOn(
  item: Pick<BacklogItem, 'state' | 'branch' | 'repo' | 'landed_at' | 'pr' | 'reset_at'>,
  cards: BoardCard[],
): BoardCard | undefined {
  const startedOrLanded = !isOpenState(item) || isLanded(item);
  if (startedOrLanded || !item.pr) {
    return cardOnBranch(item, cards);
  }
  const prCard = cards.find(
    (card) => card.kind === 'work' && card.pr?.number === item.pr && sameRepo(card.repo, item.repo),
  );
  // a reopened or someday card yields to a draft PR: it shows on its own, a ready PR carries it
  return prCard && yieldsToDraftPr(item, prCard) ? undefined : prCard;
}

/** Whether a card in `column` wears the findings tag (lapsed or left): not while it works, not once done. */
function wearsFindingsTag(column: BoardCard['column']): boolean {
  return column !== 'working' && column !== 'done';
}

/** Whether an item that rides on work (`ridesOnWork`) sat on the work or session card for its branch (its runs' views go there). */
function mergedIntoWorkCard(
  item: BacklogItem,
  homeOf: (item: BacklogItem) => BoardCard | undefined,
  ownHomeOf: (item: BacklogItem) => BoardCard | undefined,
  views: BoardAgent[],
  waiting?: { waits?: CardWait; phase?: CardPhase | null },
): boolean {
  const work = ridesOnWork(item) ? homeOf(item) : ownHomeOf(item);
  if (work) {
    mergeIntoWork(work, item, views);
    const marked = onHoldMark(item, work.agents);
    Object.assign(work, marked);
    const placed = placedColumn({
      column: work.column,
      held: !!marked.on_hold,
      waits: waiting?.waits,
      phase: waiting?.phase,
    });
    work.column = placed.column;
    if (placed.detail) {
      work.detail = placed.detail;
    }
    if (placed.story_ready) {
      work.story_ready = true;
    }
    if (waiting?.phase?.findings && wearsFindingsTag(work.column)) {
      work.findings = waiting.phase.findings;
    }
  }
  return !!work;
}

/** Columns a work card is in because nothing is running on it and nothing is asked of you on GitHub: the wait mark moves it to Agent checks (a run, a question, an error or a landing decides first). */
const IDLE_WORK_COLUMNS: BoardCard['column'][] = ['ready', 'ship', 'pr_open', 'idle', 'research'];

/**
 * The column a work card ends in once its own column (`column`: from its runs, story, PR and sessions) meets the marks on its item: a hold
 * mark with no run live (`held`, `onHoldMark`) is On hold; an item that waits for another card (`backlog after`) in an idle column is labeled
 * "waits for <title>", On hold when its runs leave nothing to an agent (`holdsForBase`), else Agent checks (a critic is owed, or a run's phase
 * says so; with no phase, as before), or keeps its column with "ships after <title>" once the base is released for review (only shipping waits).
 * The one rule the board's work cards and `once-upon card status` share.
 */
export function placedColumn(input: {
  column: BoardCard['column'];
  held: boolean;
  waits?: CardWait;
  phase?: CardPhase | null;
}): { column: BoardCard['column']; detail?: string; story_ready?: true } {
  const { column, held, waits, phase } = input;
  if (held) {
    return { column: HOLD_COLUMN };
  }
  if (!waits || !IDLE_WORK_COLUMNS.includes(column)) {
    return { column };
  }
  if (waits.released) {
    return { column, detail: `ships after ${waits.title}` };
  }
  const forBase = holdsForBase(phase);
  return {
    column: forBase ? HOLD_COLUMN : 'checks',
    detail: `waits for ${waits.title}`,
    ...(forBase?.story ? { story_ready: true as const } : {}),
  };
}

/** What `backlogCards` may be told beyond the items, cards and time: what is known of each card's links, agents and phase. */
export interface BacklogCardsOptions {
  links?: Map<string, BoardStartedLinks>;
  views?: Map<string, BoardAgent[]>;
  phases?: Map<string, CardPhase | null>;
  homeOf?: (item: BacklogItem) => BoardCard | undefined;
  /** the work card an item that does not ride on work (an open card) is the card of, by id (the board's homes): it rides there too */
  ownHomeOf?: (item: BacklogItem) => BoardCard | undefined;
  waits?: Map<string, CardWait>;
  doneHours?: number;
}

/**
 * The cards the Backlog item column shows, and the work cards' "from backlog" marks. Open items are cards in Backlog,
 * except one a work run names (`agent start --card`), which goes where its runs put it (`cardPhase`, phase.ts). A started item is one piece of work, shown once:
 *
 *   on a card    it rides on the work or session card for its repo and branch, with its runs' views in that card's
 *                `agents`; that card's column carries on
 *   no card      it is a card of its own: in Backlog ("started, no session yet" until `links` (backlog-links.ts) finds a
 *                worktree, session or agent) while no run, session or landing says more, in Done once its work merged or
 *                landed (`once-upon backlog done`), and gone `board_done_hours` after that. Its runs decide the rest (`cardPhase`):
 *                finished with a branch, it is Ready; failed or stopped, it is back in Backlog
 *
 * A card is one card: the agents whose runs name it have no card of their own (stages/agents.ts holds them out) and show on
 * this one, in `agents` (`views`, by item id).
 * Dropped items are not shown.
 */
export function backlogCards(
  items: BacklogItem[],
  cards: BoardCard[],
  nowMs: number,
  {
    links = new Map(),
    views = new Map(),
    phases = new Map(),
    homeOf = (item) => cardRiddenOn(item, cards),
    ownHomeOf = () => undefined,
    waits = new Map(),
    doneHours = shippedHours(),
  }: BacklogCardsOptions = {},
): BoardCard[] {
  const shown: BoardCard[] = [];
  for (const original of items) {
    if (isDropped(original)) {
      continue;
    }
    const link = links.get(original.id);
    // an open item that landed (`done` with no `start`) is a started one
    const derived = isOpenState(original) && isLanded(original);
    const item: BacklogItem = derived ? { ...original, state: 'started' } : original;
    const itemViews = views.get(item.id) ?? [];
    if (
      mergedIntoWorkCard(item, homeOf, ownHomeOf, itemViews, {
        waits: waits.get(item.id),
        phase: phases.get(item.id),
      })
    ) {
      continue;
    }
    const byRuns = placeByRuns(item, link, phases);
    const place =
      byRuns && item.state === 'started'
        ? placeStarted(item, link, byRuns, nowMs, doneHours)
        : byRuns;
    if (place) {
      shown.push(
        backlogCardOf(
          item,
          { original, derived, link, views: itemViews, waits: waits.get(item.id) },
          place,
          phases,
        ),
      );
    }
  }
  return shown;
}
