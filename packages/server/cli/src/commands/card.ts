/*
 * `once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]]`: stores the cards the registry's runs made before ADR-29 (the `ic_` ids), and with
 * `--cardless` gives the recent runs that name no card one each (core/src/features/runs/backfill.ts).
 * `once-upon card link ID`: writes a fact onto a stored card (ADR-29): its PR (confirmed against GitHub's head branch), story, branch
 * or worktree. `once-upon card status ID`: where a card stands and the rule that put it there. It reads the files only (ADR-15: the CLI never
 * calls the bridge, and `board` is not its to import), so the rule it prints is the run-decided one, the row of the table
 * `cardPhase` reads (state/src/queues/backlog/phase.ts, ADR-25), with the card's own facts and its runs. The board's columns.ts
 * may move the card further by its PR, its story review and its sessions; the page has the final column.
 */
import { formatTime, readSettings, repoSettings } from '@once-upon-a-diff/foundation/settings';
import { prHeadBranch } from '@once-upon-a-diff/foundation/gh';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import { archivedAgents } from '@once-upon-a-diff/state/records/agents/archive';
import {
  COLUMN_LABELS,
  PHASE_ROWS,
  cardPhase,
  runsOf,
  type CardPhase,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import { keepsColumn, placedColumn } from '@once-upon-a-diff/state/queues/backlog/cards';
import { isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import {
  readyFactsFromFiles,
  type FileReadyFacts,
} from '@once-upon-a-diff/core/features/cards/ready-facts';
import type { BoardColumn, InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import {
  attachLines,
  backfillAttach,
  backfillCards,
  backfillLine,
  BACKFILL_DAYS,
  liveWrites,
  runRegistry,
  trustedLiveness,
} from '@once-upon-a-diff/core/features/runs/service';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { stateWord } from '@once-upon-a-diff/state/records/agents/ledger';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { out } from '../output.ts';
import { settle } from './card-settle.ts';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import {
  displayStateOf,
  isOnHold,
  isOpenState,
  isSomeday,
  holdsFor,
  waitsOn,
} from '@once-upon-a-diff/state/queues/backlog/card-state';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { localStories } from '@once-upon-a-diff/core/features/review/story-lists';
import { isStoryOfCard, releasedForReview } from '@once-upon-a-diff/core/features/cards/released';

const USAGE =
  'usage: once-upon card status ID [--json] | once-upon card link ID [--pr N] [--story ID] [--branch B] [--worktree PATH] | once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]] | once-upon card settle [--rule R,...] [--write | --undo]';

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

const TIME_NOTE =
  'Not read here, so the page may still differ: a PR asking something of you (Back to you), your sessions, an Error from a session, and a branch that moved past the reviewed commit (Working).';

/** `--pr N`: a PR number, or none. */
function typedPrNumber(opts: CliOpts): number | null {
  const typed = text(opts.pr);
  if (typed === null) {
    return null;
  }
  const pr = Number(typed);
  if (!(Number.isInteger(pr) && pr > 0)) {
    throw new Error('--pr must be a PR number');
  }
  return pr;
}

/** The PR's head branch, which must fit the card and any typed --branch: a PR is another card's when it is on a different branch. */
async function headOfPr(item: BacklogItem, pr: number, typedBranch: string | null) {
  if (!item.repo) {
    throw new Error(
      `${item.id} has no repo: once-upon backlog edit ${item.id} --repo owner/name first`,
    );
  }
  const head = await prHeadBranch(item.repo, pr);
  if (!head) {
    throw new Error(`#${pr} in ${item.repo} has no head branch`);
  }
  if (typedBranch && typedBranch !== head) {
    throw new Error(
      `#${pr} is on ${head}, not ${typedBranch}: --branch must be the PR's head branch`,
    );
  }
  if (item.branch && item.branch !== head) {
    throw new Error(`#${pr} is on ${head}, not ${item.branch}: it is another card's PR`);
  }
  return head;
}

/** `card link`: the facts typed are written onto the stored card, once. A PR is checked: GitHub's head branch for it must be the card's branch (or give the card one). */
async function link(home: string, id: string, opts: CliOpts) {
  const store = new BacklogStore(home);
  const item = store.items().find((one) => one.id === id);
  if (!item) {
    throw new Error(`no card ${id}`);
  }
  const pr = typedPrNumber(opts);
  const typedBranch = text(opts.branch);
  // a card's branch moves with its runs: backlog branch does both, so link never rewrites one
  if (typedBranch && item.branch && typedBranch !== item.branch) {
    throw new Error(
      `${id} is on ${item.branch}: once-upon backlog branch ${id} ${typedBranch} moves it, and its runs`,
    );
  }
  // a PR gives the card its head branch, unless the card has one already
  const head = pr === null ? null : await headOfPr(item, pr, typedBranch);
  let branch = typedBranch;
  if (pr !== null) {
    branch = item.branch ? null : head;
  }
  const linked = store.link(id, {
    pr,
    story: text(opts.story),
    branch,
    worktree: text(opts.worktree),
    by: text(opts.by),
  });
  const facts = [
    linked.pr && `pr #${linked.pr}`,
    linked.story && `story ${linked.story}`,
    linked.branch && `branch ${linked.branch}`,
    linked.worktree && `worktree ${linked.worktree}`,
  ].filter(Boolean);
  return out(`${id} linked: ${facts.join(', ') || 'nothing to link'}`);
}

/** `card backfill`: the counts of what was (or, with --dry-run, would be) written. */
function backfill(home: string, opts: CliOpts) {
  const days = opts.days === undefined ? BACKFILL_DAYS : Number(opts.days);
  if (!(days >= 0)) {
    throw new Error('--days takes a number of days, 0 or more');
  }
  const dryRun = opts['dry-run'] === true;
  if (opts.attach === true) {
    const write = opts.write === true && !dryRun;
    return out(attachLines(backfillAttach(home, { write }), write).join('\n'));
  }
  const counts = backfillCards(home, { dryRun, cardless: opts.cardless === true, days });
  return out(backfillLine(counts, dryRun));
}

type Phase = ReturnType<typeof cardPhase>;

/**
 * The ids of the open cards released for review, as far as the files say (`releasedForReview`, core: the reading the board shares): a
 * card whose branch has a local story approved for its head, or whose run-decided phase is Ready to ship (a repo that skips review). An
 * approving PR review needs GitHub, which is not read here, so a base released only that way still reads as holding in `card status`.
 */
function releasedFromFiles(
  home: string,
  items: BacklogItem[],
  agents: LedgerAgent[],
  stories: InboxLocalStory[],
): Set<string> {
  return releasedForReview(items, {
    approvedStory: (item) =>
      stories.some((story) => story.approved_at && isStoryOfCard(story, item)),
    readyToShip: (item) =>
      cardPhase(item, runsOf(item, agents), Date.now(), {
        skipsReview: !!repoSettings(readSettings(home), item.repo).skips_review,
      })?.column === 'ship',
  });
}

/** What `card status` reports on: the stored card, its runs and the run-decided phase. */
async function statusOf(home: string, id: string) {
  // a run whose session is gone is closed first, so the column below is the stored one (the board shows the same)
  const registry = runRegistry(home);
  registry.sweep({
    ...(await trustedLiveness(home)),
    lastWrite: await liveWrites(home, registry.agents()),
  });
  const agents = registry.agents();
  const store = new BacklogStore(home);
  // the stored record (ADR-29): a card an agent made is stored under its id, hidden from the lists until adopted
  const stored = store.items().find((one) => one.id === id);
  // a card or runs that `once-upon compact` moved to the archive: the board never has them, status says so
  const archivedItem = stored ? undefined : archivedCards(home).find((one) => one.id === id);
  const item = stored ?? archivedItem;
  if (!item) {
    throw new Error(`no card ${id}`);
  }
  const runs = runsOf(item, agents);
  const archivedRuns = runsOf(item, archivedAgents(home));
  if (archivedItem) {
    return {
      item,
      stored,
      runs,
      archivedRuns,
      archivedCard: true,
      approvedVia: null,
      phase: undefined,
      shipsAfter: undefined,
      ready: undefined,
      board: undefined,
    };
  }
  const skipsReview = !!repoSettings(readSettings(home), item.repo).skips_review;
  const items = store.items();
  const stories = localStories(new StoryStore({ home }));
  const waitsFor = waitsOn(item, items);
  // only a card that waits needs the released set
  const held = waitsFor
    ? holdsFor(item, items, releasedFromFiles(home, items, agents, stories))
    : null;
  const ready = readyFactsFromFiles(home, item, runs);
  const phase = cardPhase(item, runs, Date.now(), {
    skipsReview,
    waits: !!held,
    ready: ready.facts,
  });
  return {
    item,
    stored,
    runs,
    archivedRuns,
    archivedCard: false,
    approvedVia: approvedViaOf(stories, item),
    shipsAfter: waitsFor && !held ? waitsFor.title : undefined,
    phase,
    ready,
    board: boardColumnOf({
      item,
      runs,
      phase,
      ready,
      stories: stories.filter((story) => isStoryOfCard(story, item)),
      waits: waitsFor
        ? { id: waitsFor.id, title: waitsFor.title, ...(held ? {} : { released: true as const }) }
        : undefined,
    }),
  };
}

/** The columns a local story moves a work card between: it is Ready, or Ready to ship once approved, whatever the critic still owes. */
const STORY_COLUMNS: BoardColumn[] = ['checks', 'ready', 'ship'];

/** A storyteller (row 3b) or a helper (row 3c) is running on the card: the board keeps it in Agent checks whatever story it has. */
const isTesting = (phase: CardPhase | null | undefined): boolean =>
  phase?.row === '3b' || phase?.row === '3c';

/**
 * The column the board shows: the runs' (`cardPhase`), then what the board's `columnOf` adds that the files hold (the card's local story: unreviewed
 * is Ready, approved is Ready to ship, unless a PR is open), then `placedColumn` for a hold and a wait, the rule the board's work cards use.
 */
function boardColumnOf(input: {
  item: BacklogItem;
  runs: LedgerAgent[];
  phase: CardPhase | null | undefined;
  ready: FileReadyFacts;
  stories: InboxLocalStory[];
  waits: Parameters<typeof placedColumn>[0]['waits'];
}): ReturnType<typeof placedColumn> | null {
  const { item, runs, phase, ready, stories, waits } = input;
  if (phase === null || (phase === undefined && !isOpenState(item))) {
    // off the board, or a started or dropped card with no run: its column comes from the work card it rides on, or it has none
    return null;
  }
  if (ready.merged) {
    return { column: 'done' };
  }
  let column: BoardColumn = phase?.column ?? 'backlog';
  if (STORY_COLUMNS.includes(column) && !isTesting(phase) && ready.facts.pr !== 'open') {
    if (stories.some((story) => story.approved_at)) {
      column = 'ship';
    } else if (stories.some((story) => !isReviewedStory(story))) {
      column = 'ready';
    }
  }
  const held = isOnHold(item) && !runs.some(keepsColumn);
  // a built card (row 5, or 5a held for its base) has nothing running on it: an idle work card, which a wait moves to Agent checks or On hold and labels
  const idle = waits && isIdleRow(phase, column);
  const placed = placedColumn({ column: idle ? 'idle' : column, held, waits, phase });
  return idle && placed.column === 'idle' ? { ...placed, column } : placed;
}

/** A card nothing runs on that waits for a base's review: row 5 (critic owed) or row 5a (held for its base). */
const isIdleRow = (phase: Phase, column: BoardColumn): boolean =>
  (phase?.row === '5' && column === 'checks') || (phase?.row === '5a' && column === 'hold');

type Status = Awaited<ReturnType<typeof statusOf>>;

function runJson(run: LedgerAgent) {
  return {
    id: agentKey(run),
    run: run.run,
    kind: run.kind,
    state: run.state,
    started: run.started?.toISOString() ?? null,
    ended: run.ended?.toISOString() ?? null,
  };
}

/** `push` when the card's approved local story was approved by a push, else null. */
const approvedViaOf = (stories: InboxLocalStory[], item: BacklogItem): 'push' | null =>
  stories.find((story) => story.approved_at && isStoryOfCard(story, item))?.approved_via ?? null;

function statusJson({
  item,
  stored,
  runs,
  archivedRuns,
  archivedCard,
  approvedVia,
  phase,
  shipsAfter,
  ready,
  board,
}: Status): string {
  return JSON.stringify(
    {
      id: item.id,
      title: item.title,
      state: item.state,
      repo: item.repo,
      branch: item.branch,
      hold: isOnHold(item),
      hold_reason: item.hold_reason ?? null,
      someday: isSomeday(item),
      source: stored?.source ?? null,
      worktree: stored?.worktree ?? null,
      pr: stored?.pr ?? null,
      story: stored?.story ?? null,
      session: stored?.session ?? null,
      column: phase?.column ?? null,
      board_column: board?.column ?? null,
      column_label: board ? COLUMN_LABELS[board.column] : null,
      board_detail: board?.detail ?? null,
      approved_via: approvedVia,
      ready: ready
        ? {
            pr: ready.facts.pr,
            pr_number: ready.prNumber,
            pushed: ready.facts.pushed,
            unpushed: ready.unpushed,
            answered_at: ready.answeredAt ? new Date(ready.answeredAt).toISOString() : null,
          }
        : null,
      row: phase?.row ?? null,
      rule: phase ? PHASE_ROWS[phase.row] : null,
      tried: phase?.tried ?? false,
      findings: phase?.findings ?? null,
      ships_after: shipsAfter ?? null,
      archivedCard,
      runs: runs.map(runJson),
      archivedRuns: archivedRuns.map(runJson),
    },
    null,
    2,
  );
}

function stateLine(item: BacklogItem): string {
  const where = [item.repo, item.branch].filter(Boolean).join(' ');
  const marks = [isOnHold(item) && 'on hold', isSomeday(item) && 'someday'].filter(Boolean);
  const state = displayStateOf(item);
  const why = isOnHold(item) && item.hold_reason ? `: ${item.hold_reason}` : '';
  return `state: ${state}${marks.length ? ` (${marks.join(', ')}${why})` : ''}${where ? `  ${where}` : ''}`;
}

/** The stored record's own facts, none when the card is only its runs. */
function recordLines(stored: BacklogItem | undefined): string[] {
  if (!stored) {
    return [];
  }
  const facts = [
    stored.worktree && `worktree ${stored.worktree}`,
    stored.pr && `pr #${stored.pr}`,
    stored.story && `story ${stored.story}`,
    stored.session && `session ${stored.session}`,
  ]
    .filter(Boolean)
    .map((fact) => `, ${fact}`);
  return [`record: source ${stored.source}${facts.join('')}`];
}

/** What the files say of the card's PR and push, with how old GitHub's answer is: the facts the Ready columns turn on. */
function readyLines(ready: FileReadyFacts | undefined): string[] {
  if (!ready) {
    return [];
  }
  const { facts, prNumber, answeredAt, unpushed, merged } = ready;
  const pr = {
    open: `PR #${prNumber ?? '?'} is open`,
    none: 'GitHub said no PR',
    unknown: 'no PR answer from GitHub yet (unknown)',
  }[facts.pr];
  const prText = merged ? `PR #${prNumber ?? '?'} is merged` : pr;
  let push = 'unpushed commits not known';
  if (unpushed !== null) {
    push = unpushed === 0 ? 'pushed' : `${unpushed} unpushed`;
  }
  const age = answeredAt ? `, GitHub answered ${formatAge(answeredAt)} ago` : '';
  return [
    `facts: ${prText}${age}; ${push} (github-answers.json and git, as of the bridge's last answer)`,
  ];
}

const formatAge = (answered: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - answered) / 60000));
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
};

/** The column the board shows, the rule row that decided the runs' part, and the reason for a hold or a wait. */
function columnLines(phase: Phase, board: Status['board'], item: BacklogItem): string[] {
  if (phase === undefined && !board) {
    return [
      'column: not known from the files (no run decides it: a dropped card is on no column, and a started one is shown on the work card it rides on)',
    ];
  }
  if (phase === null || !board) {
    return ['column: off the board (past its Done hour)'];
  }
  const label = COLUMN_LABELS[board.column];
  const why = [
    board.detail,
    board.column === 'hold' &&
      isOnHold(item) &&
      `held${item.hold_reason ? `: ${item.hold_reason}` : ''}`,
  ].filter(Boolean);
  const lines = [
    `column: ${label} (the board's)${why.length ? `: ${why.join('; ')}` : ''}${phase?.tried ? ' (tried: sent back by a failed or stopped run)' : ''}`,
  ];
  if (!phase) {
    return [...lines, 'rule: no run decides it: the card keeps its own state'];
  }
  if (phase.column !== board.column) {
    lines.push(`runs say: ${COLUMN_LABELS[phase.column]}`);
  }
  if (phase.findings) {
    lines.push(`findings: ${phase.findings}`);
  }
  return [
    ...lines,
    `rule: ${phase.row} ${PHASE_ROWS[phase.row]} (state/src/queues/backlog/phase.ts, ADR-25)`,
  ];
}

function runLine(home: string, run: LedgerAgent): string {
  const ended = run.ended ? `\tended ${formatTime(run.ended.toISOString(), home)}` : '';
  return `  ${agentKey(run)}\t${run.kind}\t${stateWord(run)}${ended}`;
}

function statusText(
  home: string,
  { item, stored, runs, archivedRuns, archivedCard, phase, shipsAfter, ready, board }: Status,
): string {
  return [
    `${item.id}  ${item.title}`,
    stateLine(item),
    ...(archivedCard
      ? ['archived: the card left backlog.jsonl (once-upon compact); the board does not show it']
      : recordLines(stored)),
    runs.length ? 'runs, oldest first:' : 'runs: none',
    ...runs.map((run) => runLine(home, run)),
    ...(archivedRuns.length
      ? ['archived runs (once-upon compact moved them out of agents.jsonl):']
      : []),
    ...archivedRuns.map((run) => runLine(home, run)),
    ...(archivedCard ? [] : columnLines(phase, board, item)),
    ...readyLines(ready),
    ...(phase?.row === '5a'
      ? [
          'held for its base: an approving PR review on the base is not read here (the board shows it)',
        ]
      : []),
    ...(shipsAfter
      ? [
          `released for review: ships after "${shipsAfter}" lands (its base is approved; only shipping waits)`,
        ]
      : []),
    TIME_NOTE,
  ].join('\n');
}

async function status(home: string, id: string, opts: CliOpts) {
  const found = await statusOf(home, id);
  return out(opts.json ? statusJson(found) : statusText(home, found));
}

/** `card VERB ID`: one function per verb. */
const VERBS: Record<string, (home: string, id: string, opts: CliOpts) => Promise<unknown>> = {
  link,
  status,
};

async function card(home: string, _cfg: Config, opts: CliOpts) {
  const [verb, id] = opts._ || [];
  if (verb === 'backfill' && !id) {
    return backfill(home, opts);
  }
  if (verb === 'settle' && !id) {
    return settle(home, opts);
  }
  if (!id || !Object.hasOwn(VERBS, verb ?? '')) {
    throw new Error(USAGE);
  }
  return VERBS[verb](home, id, opts);
}

export const cardCommands: Command[] = [
  {
    name: 'card',
    subs: ['status', 'link', 'backfill', 'settle'],
    usage: [
      "  once-upon card link ID [--pr N] [--story ID] [--branch B] [--worktree PATH]       writes a fact learned about a stored card onto it (the PR is checked against GitHub's head branch)",
      '  once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]]                       stores the cards of the runs made before stored cards (`ic_` ids); --cardless also gives each recent cardless run (open, or ended in the last N days, 7) a card of its agent, which moves it on the board; --attach is a dry run unless --write: it prints each card with runs, a PR or a landing and no recorded link (ADR-25) with the branch it would attach and the work card it would ride on, and lists the cards it will not attach (no branch; or a story told on its branch with no run naming it) with why',
      '  once-upon card settle [--rule C4,C5,C3,C1,C2] [--write | --undo]                    a dry run unless --write (which needs --rule): closes the stored cards of agents, sessions, PRs and stories that nothing else will, by five rules (C4 its PR ended, C5 a duplicate of a landed card, C3 its branch is settled, C1 a finished helper record, C2 it never ran); lists each card with its rule, and the offered ones no rule closes. --write journals first; --undo restores',
      '  once-upon card status ID [--json]                                                where a card stands and the rule that put it there (the run-decided row of ADR-25; the board page has the final column)',
    ],
    run: card,
  },
];
