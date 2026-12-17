/** The column a stored card has by its files alone: what `once-upon card status` prints, and what the board check compares the board with. */
import { readSettings, repoSettings } from '@once-upon-a-diff/foundation/settings';
import {
  cardPhase,
  holdsError,
  runsOf,
  type CardPhase,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import { keepsColumn, placedColumn } from '@once-upon-a-diff/state/queues/backlog/cards/index';
import { isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import type { BoardColumn, InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import { shownState, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import {
  holdsFor,
  isOnHold,
  isOpenState,
  waitsOn,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { FileReadyFacts } from './ready-facts.ts';
import { isStoryOfCard, releasedForReview } from './released.ts';

type Phase = ReturnType<typeof cardPhase>;

/** What the phase reads of the settings: each repo's `skips_review` and the Done hour. A reader that checks many cards reads them once. */
export interface FileSettings {
  repos: Parameters<typeof repoSettings>[0]['repos'];
  doneHours: number;
}

export function fileSettingsOf(home: string): FileSettings {
  const settings = readSettings(home);
  return { repos: settings.repos, doneHours: settings.board.doneHours };
}

const skipsReview = (settings: FileSettings, item: BacklogItem): boolean =>
  !!repoSettings(settings, item.repo).skips_review;

/**
 * The ids of the open cards released for review, as far as the files say (`releasedForReview`, core: the reading the board shares): a
 * card whose branch has a local story approved for its head, or whose run-decided phase is Ready to ship (a repo that skips review). An
 * approving PR review needs GitHub, which is not read here, so a base released only that way still reads as holding in `card status`.
 */
export function releasedFromFiles(input: {
  settings: FileSettings;
  items: BacklogItem[];
  agents: LedgerAgent[];
  stories: InboxLocalStory[];
  nowMs: number;
}): Set<string> {
  const { settings, items, agents, stories, nowMs } = input;
  return releasedForReview(items, {
    approvedStory: (item) =>
      stories.some((story) => story.approved_at && isStoryOfCard(story, item)),
    readyToShip: (item) =>
      cardPhase(item, runsOf(item, agents), nowMs, {
        skipsReview: skipsReview(settings, item),
        doneHours: settings.doneHours,
      })?.column === 'ship',
  });
}

/** The columns a local story moves a work card between: it is Ready, or Ready to ship once approved, whatever the critic still owes. */
const STORY_COLUMNS: BoardColumn[] = ['checks', 'ready', 'ship'];

/** A critic (row 2), an author at its plan (row 1), a storyteller (row 3b) or a helper (row 3c) is running on the card: the board keeps it in Agent checks whatever story it has. */
const isTesting = (phase: CardPhase | null | undefined): boolean =>
  phase?.row === '2' ||
  phase?.row === '3b' ||
  phase?.row === '3c' ||
  (phase?.row === '1' && phase.column === 'checks');

/** The column once the card's local story is read: approved is Ready to ship, one not yet reviewed is Ready, unless a PR is open or something is testing. */
function storyColumn(
  column: BoardColumn,
  facts: {
    phase: CardPhase | null | undefined;
    ready: FileReadyFacts;
    stories: InboxLocalStory[];
    runs: LedgerAgent[];
  },
): BoardColumn {
  const { phase, ready, stories, runs } = facts;
  if (!STORY_COLUMNS.includes(column) || isTesting(phase) || ready.facts.pr === 'open') {
    return column;
  }
  if (stories.length && hasFailedRun(runs)) {
    return 'error';
  }
  if (stories.some((story) => story.approved_at)) {
    return 'ship';
  }
  return stories.some((story) => !isReviewedStory(story)) ? 'ready' : column;
}

/** A failed run holds the card in Error, as the board's `columnOf` has it (`holdsError`); an acknowledged one reads as stopped. */
function hasFailedRun(runs: LedgerAgent[]): boolean {
  const shown = runs.map((run) => ({ run, state: shownState(run), kind: run.kind }));
  return shown.some((one) => holdsError(shown, one, (other) => other.run.started?.getTime() ?? 0));
}

/** Off the board, or a started or dropped card with no run: its column comes from the work card it rides on, or it has none. */
const isOffBoard = (item: BacklogItem, phase: CardPhase | null | undefined): boolean =>
  phase === null || (phase === undefined && !isOpenState(item));

/**
 * The column the board shows: the runs' (`cardPhase`), then what the board's `columnOf` adds that the files hold (the card's local story: unreviewed
 * is Ready, approved is Ready to ship, unless a PR is open), then `placedColumn` for a hold and a wait, the rule the board's work cards use.
 */
export function boardColumnOf(input: {
  item: BacklogItem;
  runs: LedgerAgent[];
  phase: CardPhase | null | undefined;
  ready: FileReadyFacts;
  stories: InboxLocalStory[];
  waits: Parameters<typeof placedColumn>[0]['waits'];
}): ReturnType<typeof placedColumn> | null {
  const { item, runs, phase, ready, stories, waits } = input;
  if (isOffBoard(item, phase)) {
    return null;
  }
  if (ready.merged) {
    return { column: 'done' };
  }
  const column = storyColumn(phase?.column ?? 'backlog', { phase, ready, stories, runs });
  return placeOnBoard({ column, phase, waits, held: isOnHold(item) && !runs.some(keepsColumn) });
}

function placeOnBoard(input: {
  column: BoardColumn;
  phase: CardPhase | null | undefined;
  waits: Parameters<typeof placedColumn>[0]['waits'];
  held: boolean;
}): ReturnType<typeof placedColumn> {
  const { column, phase, waits, held } = input;
  // a built card (row 5, or 5a held for its base) has nothing running on it: an idle work card, which a wait moves to Agent checks or On hold and labels
  const idle = waits && isIdleRow(phase, column);
  const placed = placedColumn({
    column: idle ? 'idle' : column,
    held,
    waits: isParkedOnStory(phase) ? undefined : waits,
    phase,
  });
  return idle && placed.column === 'idle' ? { ...placed, column } : placed;
}

/** An author parked on its story review with a critic still owed: the board keeps it in Ready whatever base it waits for (`backlogCard`'s own rule, not `placedColumn`'s). */
const isParkedOnStory = (phase: Phase): boolean =>
  phase?.row === '1' && phase.column === 'ready' && !!phase.criticOwed;

/** A card nothing runs on that waits for a base's review: row 5 (critic owed) or row 5a (held for its base). */
const isIdleRow = (phase: Phase, column: BoardColumn): boolean =>
  (phase?.row === '5' && column === 'checks') || (phase?.row === '5a' && column === 'hold');

/** A card's run-decided phase and the column the files give it, with the base it waits for (`held`: not yet released for review). */
export interface FileColumn {
  phase: Phase;
  board: ReturnType<typeof boardColumnOf>;
  waitsFor: BacklogItem | null;
  held: BacklogItem | null;
}

/** `released` is asked only for a card that waits (the set costs a phase per card), so a caller checking many cards passes one shared thunk. */
export function fileColumnOf(input: {
  settings: FileSettings;
  item: BacklogItem;
  items: BacklogItem[];
  runs: LedgerAgent[];
  agents: LedgerAgent[];
  stories: InboxLocalStory[];
  ready: FileReadyFacts;
  nowMs: number;
  released?: () => Set<string>;
}): FileColumn {
  const { settings, item, items, runs, agents, stories, ready, nowMs } = input;
  const waitsFor = waitsOn(item, items);
  const released =
    input.released ?? (() => releasedFromFiles({ settings, items, agents, stories, nowMs }));
  const held = waitsFor ? holdsFor(item, items, released()) : null;
  const phase = cardPhase(item, runs, nowMs, {
    skipsReview: skipsReview(settings, item),
    doneHours: settings.doneHours,
    waits: !!held,
    ready: ready.facts,
  });
  const board = boardColumnOf({
    item,
    runs,
    phase,
    ready,
    stories: stories.filter((story) => isStoryOfCard(story, item)),
    waits: waitsFor
      ? { id: waitsFor.id, title: waitsFor.title, ...(held ? {} : { released: true as const }) }
      : undefined,
  });
  return { phase, board, waitsFor, held };
}

/**
 * The column the files give each card at the instant of one board build (invariant (c)), from the facts the build itself used (`readyOf`:
 * its GitHub answers, pushes and moved-past reading). A card off the board and a merged PR (the board lands it by its own paths) are left out.
 */
export function fileColumnsOf(input: {
  settings: FileSettings;
  items: BacklogItem[];
  cards: BacklogItem[];
  agents: LedgerAgent[];
  stories: InboxLocalStory[];
  nowMs: number;
  readyOf: (item: BacklogItem, runs: LedgerAgent[]) => FileReadyFacts;
}): Map<string, BoardColumn> {
  const { settings, items, cards, agents, stories, nowMs, readyOf } = input;
  let released: Set<string> | undefined;
  const sharedReleased = () =>
    (released ??= releasedFromFiles({ settings, items, agents, stories, nowMs }));
  const columns = new Map<string, BoardColumn>();
  for (const item of cards) {
    const runs = runsOf(item, agents);
    const ready = readyOf(item, runs);
    const { board } = fileColumnOf({
      settings,
      item,
      items,
      runs,
      agents,
      stories,
      ready,
      nowMs,
      released: sharedReleased,
    });
    if (board && !ready.merged) {
      columns.set(item.id, board.column);
    }
  }
  return columns;
}
