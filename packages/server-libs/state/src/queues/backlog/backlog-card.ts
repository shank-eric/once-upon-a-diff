import { canonicalRepo } from '@once-upon-a-diff/terms/ids';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { isSomeday } from './cards/state.ts';
import {
  HOLD_COLUMN,
  holdsForBase,
  holdState,
  onHoldMark,
  wearsFindingsTag,
} from './placed-column.ts';
import type { CardWait } from './placed-column.ts';
import type { Placement } from './cards/placement.ts';
import type { CardPhase } from './phase/index.ts';
import type { BoardAgent, BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from './types.ts';

/** The line a card shows for starting an item, to paste into a session. */
export const startLine = (item: Pick<BacklogItem, 'id' | 'branch'>): string =>
  `once-upon backlog start ${item.id} --branch ${item.branch || '<branch>'}`;

const lane = (repo: string | null) => canonicalRepo(repo) ?? 'General';

export interface CardFacts {
  original: BacklogItem;
  derived: boolean;
  link: BoardStartedLinks | undefined;
  views: BoardAgent[];
  waits?: CardWait;
}

function outsideMark(
  item: BacklogItem,
  outside: Placement['outside'],
  column: BoardCard['column'],
): Pick<BoardCard, 'outside'> {
  return outside && hasRepoAndBranch(item) && column === 'working'
    ? { outside: { sha: outside.tip, branch: item.branch, repo: item.repo, path: outside.path } }
    : {};
}

function startedMark(
  item: BacklogItem,
  link: BoardStartedLinks | undefined,
): NonNullable<BoardCard['backlog']>['started'] {
  return item.state === 'started'
    ? { branch: item.branch, at: item.started_at, on: null, links: link ?? null }
    : null;
}

function somedayMark(item: BacklogItem, column: BoardCard['column']): { someday?: true } {
  return isSomeday(item) && item.state === 'open' && column === 'backlog' ? { someday: true } : {};
}

function backlogMark(
  item: BacklogItem,
  facts: CardFacts,
  tried: boolean,
  column: BoardCard['column'],
): NonNullable<BoardCard['backlog']> {
  const { original, derived, link, waits } = facts;
  return {
    id: item.id,
    added_by: item.added_by,
    started: startedMark(item, link),
    ...somedayMark(item, column),
    ...holdState(item),
    start_line: startLine(item),
    // an open item whose run is in the registry: what is working it, or who tried it
    agent: original.state === 'open' && !derived && link?.agent ? { links: link, tried } : null,
    ...(waits ? { waits_for: waits } : {}),
  };
}

function holdsForBaseOf(
  item: BacklogItem,
  place: Placement,
  waits: CardWait | undefined,
  phases: Map<string, CardPhase | null>,
): ReturnType<typeof holdsForBase> {
  // the runs' own place decided already (a card the merge or a landing moved to Backlog or Done keeps it)
  const phased = place.column !== 'backlog' && place.column !== 'done';
  return waits && !waits.released && phased ? holdsForBase(phases.get(item.id)) : null;
}

function shownViews(
  item: BacklogItem,
  place: Placement,
  views: BoardAgent[],
  phases: Map<string, CardPhase | null>,
): BoardAgent[] {
  const sentBackOrParked = item.state !== 'started' || phases.has(item.id);
  return place.column === 'backlog' && sentBackOrParked ? [] : views;
}

export function backlogCardOf(
  item: BacklogItem,
  facts: CardFacts,
  place: Placement,
  phases: Map<string, CardPhase | null>,
): BoardCard {
  const { views, waits } = facts;
  const { since, tried, outside, findings } = place;
  const forBase = holdsForBaseOf(item, place, waits, phases);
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
    agents: shownViews(item, place, views, phases),
    parent: null,
    focus_session: null,
    can_focus: false,
    listening: null,
    build: null,
    ...outsideMark(item, outside, column),
    ...(findings && wearsFindingsTag(column) ? { findings } : {}),
    ...marked,
    ...(forBase?.story && !marked.on_hold ? { story_ready: true as const } : {}),
    backlog: backlogMark(item, facts, tried, column),
  };
}
