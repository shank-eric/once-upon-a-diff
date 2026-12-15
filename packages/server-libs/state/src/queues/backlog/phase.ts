/**
 * The card owns its runs (ADR-25). A run names its card when it starts (`agent start --card ID`, the `card` of its start
 * row in agents.jsonl), and everything about the card's work is read from the runs that name it: no name, no time window, no copy of the repo or branch typed on the run. The card's repo and branch are the
 * run's. `runsOf` is the card's runs, and `cardPhase` is the one table that turns them into the column.
 *
 * A run of an agent restarted under the same sid and name (a fix round) is a second run of the card, kept in the agent's
 * `earlier` (events.ts). A run whose `card` is unknown or dropped is nobody's: it is an agent card of its own (agent-home.ts).
 * A run with no `card` at all (a row from before ADR-25, a helper) is read by nothing here.
 * Pure: the board gathers the facts.
 */
import type { BoardColumn } from '@once-upon-a-diff/contracts/types';
import { isEndState } from '@once-upon-a-diff/contracts/files/agent-states';
import { sameRepo } from '@once-upon-a-diff/terms/ids';
import { isSilentPast } from '@once-upon-a-diff/terms/run-windows';
import {
  STALE_MS,
  runIsLive,
  runIsOpen,
  runIsStale,
  isTestingHelper,
  runIsWorking,
  runIsWorkingLive,
} from '../../records/agents/events.ts';
import {
  findingsLeftForReader,
  isAcked,
  isCritic,
  isStoryteller,
  lastActivity,
  type LedgerAgent,
} from '../../records/agents/ledger.ts';
import { agentKey } from './claims.ts';
import { UNKNOWN_READY, readyColumn, type ReadyFacts } from './ready.ts';
import type { BacklogItem } from './types.ts';
import { isUncheckedConflictFix } from './unchecked-fix.ts';
import {
  isClosed,
  isDropped,
  isListed,
  isShippedPast,
  isSomeday,
  resetAtMs,
  shippedAt,
  shippedHours,
} from './card-state.ts';

/** A run that changes the card's phase: an author's or fixer's (kind author), or an old row with no kind. A researcher's, a helper's or a storyteller's does not: a lookup is not the work (a live helper on a built card still holds it in Agent checks, row 3c). */
export const isWorkRun = (run: Pick<LedgerAgent, 'kind'>): boolean =>
  !run.kind || run.kind === 'author';

/**
 * A failed run holds its card in Error unless it is a work run that a later work run replaced (the newest author or fixer run by
 * start time): a failed critic or storyteller always does. `agents` are the runs as shown (an acknowledged one reads as stopped).
 */
export function holdsError<T extends { state: string; kind?: LedgerAgent['kind'] }>(
  agents: T[],
  agent: T,
  startedMs: (one: T) => number,
): boolean {
  if (agent.state !== 'failed') {
    return false;
  }
  if (!isWorkRun(agent)) {
    return true;
  }
  const latest = agents
    .filter(isWorkRun)
    .reduce((best, one) => (startedMs(one) >= startedMs(best) ? one : best), agent);
  return latest === agent;
}

/** Whether a run is a research run (a lookup run: not a work run, so isWorkRun does not count it): by kind, or by role on an old row. */
export const isResearchRun = (run: Pick<LedgerAgent, 'kind' | 'role'>): boolean =>
  run.kind === 'research' || run.role === 'research';

/** One run's start time, for ordering (a run with none sorts first). */
const startedAt = (run: LedgerAgent): number => run.started?.getTime() ?? 0;

/** The runs of each card in one agents list, oldest first (built once per list: a build asks for every card). */
const runsByCard = new WeakMap<
  LedgerAgent[],
  { size: number; byCard: Map<string, LedgerAgent[]> }
>();

function runIndex(agents: LedgerAgent[]): Map<string, LedgerAgent[]> {
  const kept = runsByCard.get(agents);
  if (kept && kept.size === agents.length) {
    return kept.byCard;
  }
  const byCard = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap((agent) => [...(agent.earlier ?? []), agent])) {
    if (run.card) {
      const runs = byCard.get(run.card) ?? [];
      runs.push(run);
      byCard.set(run.card, runs);
    }
  }
  for (const runs of byCard.values()) {
    runs.sort((first, second) => startedAt(first) - startedAt(second));
  }
  runsByCard.set(agents, { size: agents.length, byCard });
  return byCard;
}

/**
 * Every run on the card, oldest first: the latest run of each agent and the runs before it, whose registered `card` is the
 * item's id. A run is as it stood when it ended, so a fix round's run is its own entry.
 */
export function runsOf(item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): LedgerAgent[] {
  return [...(runIndex(agents).get(item.id) ?? [])];
}

/**
 * The work run that accounts for a branch tip: one still going (running, at a plan or fixing, with a sign of life inside its
 * stale time; a parked or waiting one does not), or one that finished done with a commit that is the tip (a short sha counts
 * either way round). Null means the branch moved outside every run. The board's three "moved" rules and `recordFix` ask this
 * one question.
 */
export function coveringRun(runs: LedgerAgent[], tip: string, nowMs: number): LedgerAgent | null {
  const head = tip.toLowerCase();
  const covers = (run: LedgerAgent): boolean => {
    if (runIsWorking(run)) {
      return runIsWorkingLive(run, nowMs);
    }
    const commit = run.result?.commit?.toLowerCase() ?? '';
    return (
      run.state === 'done' &&
      commit.length >= 7 &&
      (head.startsWith(commit) || commit.startsWith(head))
    );
  };
  return [...runs].reverse().find((run) => isWorkRun(run) && covers(run)) ?? null;
}

/**
 * Why dropping the card would leave a live run on no card, or null when it would not: a run of the card (the latest of an agent
 * or one before it) that is still open is stranded, so the drop says to move it first (`backlog drop ID --into CARD`). Runs
 * that are all over strand nothing live (the board hides them with the dropped card), so such a card, an implicit one too,
 * drops bare.
 */
export function dropRunsProblem(
  item: Pick<BacklogItem, 'id'>,
  agents: LedgerAgent[],
): string | null {
  const open = runsOf(item, agents).filter(runIsOpen);
  if (!open.length) {
    return null;
  }
  const names = [...new Set(open.map((run) => run.name))].join(', ');
  return `${item.id} has ${open.length} open run${open.length === 1 ? '' : 's'} (${names}): dropping it would leave them on no card. Move them first: once-upon backlog drop ${item.id} --into CARD`;
}

/** The latest run of each agent on the card (a fix round replaces its author's first run), as it stood, oldest first: what the card shows. */
export function agentsOnCard(item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): LedgerAgent[] {
  const latest = new Map<string, LedgerAgent>();
  for (const run of runsOf(item, agents)) {
    latest.set(agentKey(run), run);
  }
  return [...latest.values()];
}

/**
 * Whether a run is a question its card has moved past: it waits (a question, not your story review) but a later run of the same
 * kind on the card finished `done`, so the card is not waiting on it (a critic's question is outlived by a later critic, an
 * author's by a later author: a later helper says nothing about an author's question). The run stays open in the ledger; only
 * the column ignores it. `runs` must be every run on the card (`runsOf`), not `agentsOnCard`'s latest per agent: the run that
 * outlived it is usually another agent's.
 */
export function isSupersededRun(run: LedgerAgent, runs: LedgerAgent[]): boolean {
  if (run.state !== 'waiting' || run.review) {
    return false;
  }
  const sameClass = (other: LedgerAgent) =>
    isWorkRun(run) ? isWorkRun(other) : other.kind === run.kind;
  return runs.some(
    (other) =>
      other !== run &&
      sameClass(other) &&
      other.state === 'done' &&
      startedAt(other) > startedAt(run),
  );
}

/**
 * Whether a work run names the card: then the card is read by its runs (`cardPhase`). A card no work run names is a started
 * or pending card, not a phase: a critic, a helper or a researcher alone does not say where the card is.
 */
export const namedByRuns = (item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): boolean =>
  runsOf(item, agents).some(isWorkRun);

/** Whether a card marked research has a research run: then the board reads the card by its runs too (row 1r, and the landed row 7). */
export const hasResearchRun = (
  item: Pick<BacklogItem, 'id' | 'research'>,
  agents: LedgerAgent[],
): boolean => !!item.research && runsOf(item, agents).some(isResearchRun);

/** The agent whose run drives the card's column, as that run stood: the latest work run on the card, or null when none names it. */
export function workAgent(
  item: Pick<BacklogItem, 'id'>,
  agents: LedgerAgent[],
): LedgerAgent | null {
  const work = runsOf(item, agents).filter(isWorkRun);
  return work.length ? work[work.length - 1] : null;
}

/** The keys of the agents whose latest run names a card that exists and is not dropped: the card shows them, so they have no card of their own. */
export function carriedKeys(items: BacklogItem[], agents: LedgerAgent[]): Set<string> {
  const live = new Set(items.filter((item) => !isDropped(item)).map((item) => item.id));
  return new Set(
    agents.filter((agent) => agent.card && live.has(agent.card)).map((agent) => agentKey(agent)),
  );
}

/** The name the board shows for each column (the web's columns/layout.ts keeps the same labels, pinned by a test); Idle is a lane with no heading, so it is named for status only. */
export const COLUMN_LABELS: Record<BoardColumn, string> = {
  backlog: 'Backlog',
  thinking: 'Thinking',
  working: 'Working',
  checks: 'Agent checks',
  hold: 'On hold',
  waiting: 'Waiting',
  research: 'Research',
  ready: 'Ready for your review',
  ship: 'Ready to ship',
  error: 'Error',
  pr_open: 'PR open',
  back: 'Back to you',
  done: 'Done',
  idle: 'Idle',
};

/** Where a card with runs goes. `when` is the latest time that decided it (for the card's "since"); `tried` marks a card sent back to Backlog. */
export interface CardPhase {
  column: BoardColumn;
  when: number | null;
  tried: boolean;
  /** the key into PHASE_ROWS of the row that decided it: `once-upon card status` prints it */
  row: PhaseRow;
  /** row 6 only: Working because the branch moved past the run's commit, with no run behind the tip (the card says "changed outside a run") */
  outside?: { tip: string; path: string };
  /** row 1 parked on your story review only: no critic has passed or been skipped, so an agent still has checking to do (never On hold) */
  criticOwed?: true;
  /** rows 1 (parked Ready), 5a and 6 only: the latest critic's findings are still open, `left` for the reader (`agent left`) or `lapsed` (silent past STALE_MS, never handled) */
  findings?: 'left' | 'lapsed';
  /** rows 5 and 6 only: the latest fix was a conflict fix that kept the approval and no critic has finished since: an approved story waits in Agent checks, not Ready to ship (`placedColumn`) */
  uncheckedFix?: true;
}

/** The rows of the table `cardPhase` reads, one line each: the doc comment below and `once-upon card status` both say it from here. */
export const PHASE_ROWS = {
  '1': 'a work run is open: waiting (a question, unless a later work run finished done) is Waiting, parked on your story review is Ready, plan is Agent checks, running or fixing is Working',
  '1r': "a card marked research (no code) has a research run open: running is Working, waiting (a question) is Waiting, whatever branch the card has; the run's done hand-back lands it (row 7), failed or stopped leaves it as it was",
  '1b': 'set aside after its last run: a reopen or someday newer than every run on the card (a beat included) is Backlog; a new run after it ends this',
  '2': 'a critic is open (one parked on a question too): Agent checks',
  '3': 'the latest work run failed (Error) or stopped (back in Backlog, tried), unless the card is built on a commit a run recorded (then an acked or stopped run reads rows 4 to 6)',
  '3b': 'a storyteller is running: Agent checks; one parked on a question of its own (not your story review) is Waiting, unless its session is dead (silent for a day): then it holds nothing',
  '3c': 'built, and a helper run is running with a beat in the last hour (a test run, a read-only check): Agent checks; a helper alone on a card that is not built, or one finished or silent for an hour, holds nothing',
  '4': 'fixes are due: the latest critic finished with findings after the latest work run: Agent checks until a fix run opens, unless the editor marked the findings left for the reader (`agent left`) or they lapsed (silent past STALE_MS): they then stay on the card as the tag `left` or `lapsed`',
  '5': 'built, and no critic has passed (none yet, or the latest failed, stopped or died), with no skip recorded: Agent checks (the next actor is a session: start an author, start a critic, or rerun it; you may skip the critic), even when the card waits for another card',
  '5a': 'built and checked (a critic passed, or the critic is skipped), and the card is held for another card that is still open and not released for review, i.e. not approved (`backlog after`): On hold, labeled "waits for <title>"; it moves on by itself when that card is approved (then only shipping waits) or lands',
  '6': 'built, with a branch: an open PR is PR open; pushed with no PR is Ready to ship; else Ready for your review, or Working when the board sees the branch moved past the commit its run finished at (a repo whose settings say skips_review: Ready to ship)',
  '7': 'no branch, or landed (`backlog done`): Done for the Done hour after the work ended or landed, then off the board',
} as const;

export type PhaseRow = keyof typeof PHASE_ROWS;

const msOf = (date: Date | null | undefined): number | null => (date ? date.getTime() : null);

/** What `cardPhase` may be told beyond the item and its runs: what is known of the branch, the repo's review setting, and the Done hours. */
export interface PhaseOptions {
  ready?: ReadyFacts;
  skipsReview?: boolean;
  waits?: boolean;
  doneHours?: number;
}

/**
 * The column of a card from its runs, first row that fits (ADR-25). `runs` is `runsOf(item, agents)`, oldest first.
 *
 *   1  a work run is open        waiting (a question) is Waiting, parked on your story review (`review`) is Ready; plan is Agent checks (the plan to check); running or fixing is
 *                                Working. A fix round is the card's run, so it is Working here whether or not it was told `fixing`
 *   1r a research run is open    a card marked research (`backlog research`, or `dispatch --role research`) with a research run running: Working. Read after the landed
 *                                arm, before the critic and built rows (a branch on the card would make it row 5), and never through isWorkRun. The run's done hand-back
 *                                lands the card (row 7); failed or stopped leaves it as it was
 *   1b set aside after its runs  a reopen or a someday (`reset_at`; a hold is not one: it keeps the work) newer than the last sign of every run on the card: back in Backlog,
 *                                whatever its runs or story say, until a run, a beat or a rebuilt story comes after the park. Read after row 1
 *                                (an open work run) and the landed arm, before the critic, failure and built rows
 *   2  a critic is open          Agent checks, in every repo (an open critic with no sign of life for STALE_MS is dead and holds nothing)
 *   3  the latest work run       failed: Error (until `agent ack` clears it or the card is set aside as someday, then as stopped); stopped: back in Backlog, tried.
 *                                A built card (a run recorded a commit on it) is never sent back: acked or stopped, it reads on at rows 4 to 6
 *   3b a storyteller is open     running with a sign of life in the last hour: Agent checks, in every repo (a failed build is read first).
 *                                Parked on a question of its own (not your story review): Waiting, until silent for STALE_MS (a dead session's question holds nothing)
 *   3c a helper is running      on a built card, with a beat in the last hour: Agent checks (an agent is testing it, so it is not yet Ready for your review). A helper on a card
 *                                that is not built, or one finished or silent for an hour, holds nothing
 *   4  fixes are due             the latest critic finished with findings above 0, after the latest work run
 *                                ended (and under STALE_MS ago: findings nobody fixed lapse, but stay on the card as the tag `lapsed`): Agent checks until a fix run opens (row 1), unless `agent left` marked
 *                                them left for the reader as 'Agent review:' story comments: the card goes on to row 5a or 6
 *   5  built, no critic passed   (built: started on a branch, or an agent-made card on a branch whose author finished done with a commit)
 *                                no critic yet, or the latest failed, was stopped or died, and the card's critic is not skipped
 *                                (`backlog skip-critic`): Agent checks (the next actor is a session; Waiting is only for Eric's questions), also when it
 *                                waits for another card. A card that is not built (landed, or no branch) never waits here: it is row 7
 *   5a built and checked, held for a card `backlog after` names that is still open and not released for review (approved: `holdsFor`): On hold (read after row 5; rows 1 to 4 decide first)
 *   6  built                     With a branch: an open PR is PR open; pushed with no PR is Ready to ship (ready.ts); else Ready for
 *                                your review. A repo whose settings say skips_review (`skipsReview`): Ready to ship. Facts not known
 *                                yet keep Ready for your review
 *   7  no branch, or landed      Done for `board_done_hours` after the work ended (a landed card: after it landed), then null (off the board).
 *                                A landed card (`backlog done`) leaves the review columns whatever its runs or story say, so it is
 *                                read right after row 1 (an open work run), before the critic and storyteller holds and the built rows
 *
 * A critic that finished done with no findings count (an old row) reads as a pass, as it always did; `agent finish` no
 * longer takes a carded critic's done without one. Null when the card is past its Done hour, or has nothing to say (no
 * work run and not started on a branch): the card keeps its own state.
 */
export function cardPhase(
  item: Pick<BacklogItem, 'state' | 'repo' | 'branch' | 'critic_skipped'> &
    Partial<Pick<BacklogItem, 'landed_at' | 'someday' | 'reset_at' | 'source' | 'research'>>,
  runs: LedgerAgent[],
  nowMs: number,
  {
    ready = UNKNOWN_READY,
    skipsReview = false,
    waits = false,
    doneHours = shippedHours(),
  }: PhaseOptions = {},
): CardPhase | null | undefined {
  const facts = phaseFacts(item, runs, nowMs, { ready, skipsReview, waits, doneHours });
  for (const rule of PHASE_RULES) {
    const verdict = rule(facts);
    if (verdict !== NEXT_ROW) {
      return withUncheckedFix(withFindings(verdict, facts), facts);
    }
  }
  return undefined;
}

/** Rows 1 (parked Ready), 5a and 6 carry the open findings as a tag; no other row (an agent has work, or the card is done or off). */
function withFindings(
  verdict: CardPhase | null | undefined,
  facts: PhaseFacts,
): CardPhase | null | undefined {
  const carries =
    verdict &&
    (verdict.row === '5a' ||
      verdict.row === '6' ||
      (verdict.row === '1' && verdict.column === 'ready'));
  const findings = carries ? openFindings(facts) : undefined;
  return verdict && findings && findings !== 'fresh' ? { ...verdict, findings } : verdict;
}

/** Rows 5 and 6 carry `uncheckedFix` while the card's latest fix is a conflict fix no critic has checked. */
function withUncheckedFix(
  verdict: CardPhase | null | undefined,
  { latestWork, critics, item }: PhaseFacts,
): CardPhase | null | undefined {
  const holds = verdict?.row === '5' || verdict?.row === '6';
  return verdict && holds && isUncheckedConflictFix(latestWork, critics, item.critic_skipped)
    ? { ...verdict, uncheckedFix: true }
    : verdict;
}

/** What the rows read of a card: its runs, how old they are and whether it is built. */
interface PhaseFacts {
  item: Pick<BacklogItem, 'state' | 'repo' | 'branch' | 'critic_skipped'> &
    Partial<Pick<BacklogItem, 'landed_at' | 'someday' | 'reset_at' | 'source' | 'research'>>;
  runs: LedgerAgent[];
  nowMs: number;
  /** how long a landed card, or work that ended, stays Done */
  doneHours: number;
  ready: ReadyFacts;
  skipsReview: boolean;
  /** the card waits for another card that is still open */
  waits: boolean;
  critics: LedgerAgent[];
  latestWork: LedgerAgent | undefined;
  latestCritic: LedgerAgent | undefined;
  /** started on a branch, or an open card on a branch whose author finished with a commit */
  built: boolean;
  /** when the latest work run ended */
  when: number | null;
  /** open, and heard from within its kind's stale limit */
  alive: (run: LedgerAgent) => boolean;
}

/** A row's verdict: the card's phase, null (off the board), undefined (nothing to say), or NEXT_ROW (this row does not fit). */
const NEXT_ROW = Symbol('next row');
type PhaseVerdict = CardPhase | null | undefined | typeof NEXT_ROW;

/** The open-run rule under the name the rows read as prose. */
const isOpenRun = runIsOpen;

/** A work run that finished as a plan: done with no commit and no branch it made, its last state before the finish `plan` (older rows: an outcome that says "plan"). */
const isPlanRun = (run: LedgerAgent): boolean =>
  run.state === 'done' &&
  !run.result?.commit &&
  !run.result?.branch &&
  !run.uncommitted &&
  (run.planned === true || /^plan\b/i.test(run.outcome ?? ''));

/** Whether the card's work runs are all plans (and there is one): a plan stop is not a build. */
const onlyPlans = (runs: LedgerAgent[]): boolean => {
  const work = runs.filter(isWorkRun);
  return work.length > 0 && work.every(isPlanRun);
};

/**
 * Whether the card is built: started on a branch, or an open card on a branch whose author finished done with a commit.
 * A dispatch has no `backlog start` (ADR-25), so the finished work stands for it, whoever made the card.
 */
export function isBuilt(
  item: Pick<BacklogItem, 'state' | 'branch' | 'research'>,
  runs: LedgerAgent[],
): boolean {
  // a research card builds nothing: no critic, story or PR is owed for it, whatever branch it carries
  if (!item.branch || item.research) {
    return false;
  }
  if (item.state === 'started') {
    // a branch a plan stop only named is not built: the run that finished is the plan, not the work
    return !onlyPlans(runs);
  }
  return item.state === 'open' && runs.some(madeCommit);
}

/** A work run that ended (done, failed or stopped) with a commit recorded on it: a hand-back's, or the sweep's for a run it ended. */
const madeCommit = (run: LedgerAgent): boolean =>
  isWorkRun(run) && isEndState(run.state) && !!run.result?.commit;

function phaseFacts(
  item: PhaseFacts['item'],
  runs: LedgerAgent[],
  nowMs: number,
  { ready, skipsReview, waits, doneHours }: Required<PhaseOptions>,
): PhaseFacts {
  const critics = runs.filter(isCritic);
  const latestWork = runs.filter(isWorkRun).pop();
  const settledAt = (run: LedgerAgent) => msOf(run.ended ?? run.lastEvent ?? run.started) ?? 0;
  return {
    item,
    runs,
    nowMs,
    doneHours,
    ready,
    skipsReview,
    waits,
    critics,
    latestWork,
    latestCritic: [...critics].sort((first, second) => settledAt(second) - settledAt(first))[0],
    built: isBuilt(item, runs),
    when: msOf(latestWork?.ended),
    alive: (run) => runIsLive(run, nowMs),
  };
}

const phaseOf = (
  column: BoardColumn,
  row: PhaseRow,
  when: number | null,
  tried = false,
): CardPhase => ({ column, when, tried, row });

const tooOld = (when: number | null, nowMs: number, hours: number) =>
  when !== null && isShippedPast(when, nowMs, hours);

/** Row 1: a work run is open. */
function rowOpenWork(facts: PhaseFacts): PhaseVerdict {
  const { runs } = facts;
  const working = runs
    .filter(isWorkRun)
    .reverse()
    .find((run) => isOpenRun(run) && !isSupersededRun(run, runs));
  if (!working) {
    return NEXT_ROW;
  }
  const when = msOf(working.ended);
  if (working.state === 'waiting') {
    const parked = phaseOf(holdsWaiting(working) ? 'waiting' : 'ready', '1', when);
    return isCriticOwed(facts) ? { ...parked, criticOwed: true } : parked;
  }
  return phaseOf(working.state === 'plan' ? 'checks' : 'working', '1', when);
}

/** Row 7, landed: Done for `board_done_hours` after it landed, whatever its runs say. */
function rowLanded({ item, nowMs, doneHours }: PhaseFacts): PhaseVerdict {
  const landedMs = shippedAt(item, undefined, nowMs);
  if (landedMs === null) {
    return NEXT_ROW;
  }
  return tooOld(landedMs, nowMs, doneHours) ? null : phaseOf('done', '7', landedMs);
}

/** Row 1r: a research card with a research run open: running is Working, waiting (a question) is Waiting. */
function rowOpenResearch({ item, runs }: PhaseFacts): PhaseVerdict {
  const open = runs.find(
    (run) => isResearchRun(run) && isOpenRun(run) && !isSupersededRun(run, runs),
  );
  if (!item.research || !open) {
    return NEXT_ROW;
  }
  return phaseOf(open.state === 'waiting' ? 'waiting' : 'working', '1r', null);
}

/** Row 1b: set aside (a reopen or someday) after every run on the card, a beat included: back in Backlog. */
function rowParked({ item, runs, latestWork }: PhaseFacts): PhaseVerdict {
  const parkedMs = resetAtMs(item);
  if (
    Number.isNaN(parkedMs) ||
    !latestWork ||
    // a live run of any kind (a critic, a storyteller, a helper) keeps the card on the board with its agents
    runs.some(isOpenRun) ||
    !runs.every((run) => parkedMs > (lastActivity(run)?.getTime() ?? 0))
  ) {
    return NEXT_ROW;
  }
  // a set aside card whose last work run failed or was stopped stays marked tried, as row 3 marks it
  const tried = latestWork.state === 'failed' || latestWork.state === 'stopped';
  return phaseOf('backlog', '1b', parkedMs, tried);
}

/** Row 2: a critic is open. */
function rowOpenCritic({ critics, runs, alive }: PhaseFacts): PhaseVerdict {
  // a critic a later critic outlived is not shown, so its open question holds nothing
  return critics.some((run) => alive(run) && !isSupersededRun(run, runs))
    ? phaseOf('checks', '2', null)
    : NEXT_ROW;
}

/**
 * Whether the work after a critic's findings was never finished: a done work run since the critic ended would have been the
 * fix. A failed or stopped fix round is not, so the findings are still due.
 */
const fixesStillDue = ({ latestCritic, runs }: PhaseFacts): boolean =>
  latestCritic?.state === 'done' &&
  (latestCritic.findings ?? 0) > 0 &&
  !runs.some(
    (run) =>
      isWorkRun(run) &&
      run.state === 'done' &&
      (msOf(run.ended) ?? 0) > (msOf(latestCritic.ended) ?? 0),
  );

/** Row 3: the latest work run failed or stopped. */
function rowFailed(facts: PhaseFacts): PhaseVerdict {
  const { item, latestWork, built, runs } = facts;
  // a card you set aside (someday) after its failure is dealt with: it goes back to Backlog, as an acked one does
  if (latestWork?.state === 'failed' && !isAcked(latestWork) && !isSomeday(item)) {
    return phaseOf('error', '3', msOf(latestWork.ended));
  }
  if (!latestWork || (latestWork.state !== 'failed' && latestWork.state !== 'stopped')) {
    return NEXT_ROW;
  }
  // an acknowledged or stopped run does not demote work that was built: the card goes on to rows 5 and 6 (or 4, when the
  // fix round that failed left findings due). Built needs a commit on a run (an earlier hand-back or the sweep's record)
  if (built && !isSomeday(item) && runs.some(madeCommit)) {
    // findings that lapsed or were left for the reader stay a tag on rows 5a/6, not Agent checks again
    const open = openFindings(facts);
    return fixesStillDue(facts) && open !== 'left' && open !== 'lapsed'
      ? phaseOf('checks', '4', msOf(latestWork.ended))
      : NEXT_ROW;
  }
  return phaseOf('backlog', '3', msOf(latestWork.ended), true);
}

/**
 * Whether a run parked at `waiting` is a question for you, the one thing that holds its card in Waiting (the rows and the
 * board both ask this): a work run's (row 1) or a storyteller's (row 3b). Not one parked on your story review (`review`:
 * Ready, row 1), and not a critic's or a helper's, whose question reads Agent checks (rows 2 and 5: the next actor is a
 * session). Whether the run is live or has been outlived is for the caller (`isSupersededRun`, `alive`).
 */
export const holdsWaiting = (run: Pick<LedgerAgent, 'kind' | 'state' | 'review'>): boolean =>
  run.state === 'waiting' && !run.review && (isWorkRun(run) || isStoryteller(run));

/**
 * Whether a storyteller's question is over because its session is dead: it waits, but has been silent past STALE_MS, so
 * nobody is there to answer. The card ignores it, as it does a superseded question (the run stays open in the ledger).
 */
export const isDeadQuestion = (run: LedgerAgent, nowMs: number): boolean =>
  isStoryteller(run) && holdsWaiting(run) && runIsStale(run, nowMs);

/** Row 3b: a storyteller is running (Agent checks) or asking a question (Waiting). */
function rowStoryteller({ runs, alive }: PhaseFacts): PhaseVerdict {
  const live = runs.filter((run) => isStoryteller(run) && alive(run));
  if (live.some(holdsWaiting)) {
    return phaseOf('waiting', '3b', null);
  }
  return live.some((run) => run.state === 'running') ? phaseOf('checks', '3b', null) : NEXT_ROW;
}

/** Row 3c: a built card with a helper running with a beat in the last hour. */
function rowHelper({ runs, nowMs, built }: PhaseFacts): PhaseVerdict {
  const testing = runs.some((run) => isTestingHelper(run, nowMs));
  return built && testing ? phaseOf('checks', '3c', null) : NEXT_ROW;
}

/** No work run and not started on a branch: nothing to say. */
function rowNothing({ latestWork, built, runs, item, ready }: PhaseFacts): PhaseVerdict {
  // a card whose only work run is a finished plan has nothing built either: it keeps its own state, unless row 6's open PR holds it
  const planOnly = onlyPlans(runs) && !hasOpenPr(item, ready);
  return (!latestWork || planOnly) && !built ? undefined : NEXT_ROW;
}

/**
 * What the latest critic's findings stand as: `fresh` (owed a fix: row 4), `left` (`agent left` marked them for the reader) or
 * `lapsed` (silent past STALE_MS, never handled). Left and lapsed stand until a done work run or a later critic comes after;
 * a failed or stopped fix round does not clear them: it leaves the tag (rows 5a/6), not row 4.
 */
function openFindings(facts: PhaseFacts): 'fresh' | 'left' | 'lapsed' | undefined {
  const { latestCritic: critic, when, nowMs } = facts;
  if (!critic || critic.state !== 'done' || (critic.findings ?? 0) === 0) {
    return undefined;
  }
  const lapsed = isSilentPast(msOf(critic.ended) ?? nowMs, nowMs, STALE_MS);
  if (findingsLeftForReader(critic)) {
    return fixesStillDue(facts) ? 'left' : undefined;
  }
  if (lapsed) {
    return fixesStillDue(facts) ? 'lapsed' : undefined;
  }
  return (when ?? 0) <= (msOf(critic.ended) ?? 0) ? 'fresh' : undefined;
}

/** Row 4: fixes are due. */
function rowFixesDue(facts: PhaseFacts): PhaseVerdict {
  const { latestCritic } = facts;
  return latestCritic && openFindings(facts) === 'fresh'
    ? phaseOf('checks', '4', msOf(latestCritic.ended))
    : NEXT_ROW;
}

/** Whether a built card's critic is owed: none has passed (none yet, or the latest failed, stopped or died) and none is skipped. */
function isCriticOwed({ latestCritic, item }: Pick<PhaseFacts, 'latestCritic' | 'item'>): boolean {
  const unchecked = !latestCritic || latestCritic.state !== 'done';
  return unchecked && !item.critic_skipped;
}

/** Row 5: built, and no critic has passed. */
function rowNoCritic(facts: PhaseFacts): PhaseVerdict {
  return facts.built && isCriticOwed(facts) ? phaseOf('checks', '5', facts.when) : NEXT_ROW;
}

/** Row 5a: built and checked, and waiting for another card: no agent has work left, so it is On hold. */
function rowWaitsFor({ built, waits, when }: PhaseFacts): PhaseVerdict {
  return built && waits ? phaseOf('hold', '5a', when) : NEXT_ROW;
}

/** An open PR on the card's branch. */
function hasOpenPr(item: Pick<BacklogItem, 'branch'>, ready: PhaseFacts['ready']): boolean {
  return !!item.branch && ready.pr === 'open';
}

/** Row 6: built, or on a branch with an open PR. */
function rowBuilt({ item, built, ready, skipsReview, when }: PhaseFacts): PhaseVerdict {
  // a branch with an open PR is never retired by row 7, whatever the card's state or its run's result
  if (!built && !hasOpenPr(item, ready)) {
    return NEXT_ROW;
  }
  const column = readyColumn(ready, skipsReview);
  return {
    ...phaseOf(column, '6', when),
    ...(column === 'working' && ready.moved ? { outside: ready.moved } : {}),
  };
}

/** Row 7: no branch: Done for `board_done_hours` after the work ended. */
function rowDone({ item, when, nowMs, doneHours }: PhaseFacts): PhaseVerdict {
  // an open card on a branch that was never built (a finished planner): its runs decide nothing, so it stays in Backlog
  if (item.branch && item.state === 'open') {
    return undefined;
  }
  return tooOld(when, nowMs, doneHours) ? null : phaseOf('done', '7', when);
}

/** The rows in order: the first that fits decides. */
const PHASE_RULES: ((facts: PhaseFacts) => PhaseVerdict)[] = [
  rowOpenWork,
  rowLanded,
  rowOpenResearch,
  rowParked,
  rowOpenCritic,
  rowFailed,
  rowStoryteller,
  rowHelper,
  rowNothing,
  rowFixesDue,
  rowNoCritic,
  rowWaitsFor,
  rowBuilt,
  rowDone,
];

/**
 * The joins between runs and cards that do not hold, one line each, for `once-upon doctor` (read only: nothing is fixed here):
 * a run naming a card that is not there or was dropped, a run whose typed repo or branch is not its card's (the card's is
 * the one the board reads), a finish naming another card than its start, a run still open with no sign of life for STALE_MS,
 * and a card with two open author runs at once (a restart of one agent is a fix round, not a second). `known` is the ids of every
 * stored card (`items` are the listed ones, which the other checks are about): a run on a stored card an agent, a session, a PR or a
 * story made is on a card, and is checked no further, as a run on an implicit card is.
 */
export function cardRunProblems(
  items: BacklogItem[],
  agents: LedgerAgent[],
  nowMs: number,
  known: ReadonlySet<string> = new Set(items.map((item) => item.id)),
): string[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const runs = agents.flatMap((agent) => [...(agent.earlier ?? []), agent]);
  return [
    ...runs.flatMap((run) =>
      runJoinProblems(run, run.card ? byId.get(run.card) : undefined, known),
    ),
    ...agents.flatMap((agent) => silentProblems(agent, nowMs)),
    ...items.flatMap((item) => twoAuthorProblems(item, agents)),
  ];
}

/** The joins of one run to its card that do not hold: a missing or dropped card, a typed repo or branch that is not the card's, a finish naming another card. */
function runJoinProblems(
  run: LedgerAgent,
  item: BacklogItem | undefined,
  known: ReadonlySet<string>,
): string[] {
  const label = `${agentKey(run)}${run.run ? ` ${run.run}` : ''}`;
  if (run.card && !item && known.has(run.card)) {
    return [];
  }
  if (run.card && (!item || isDropped(item))) {
    return [`${label} names ${run.card}, which ${item ? 'was dropped' : 'is not a card'}`];
  }
  if (!item) {
    return [];
  }
  const problems: string[] = [];
  if (run.repo && item.repo && !sameRepo(run.repo, item.repo)) {
    problems.push(`${label} typed repo ${run.repo}, its card ${item.id} is on ${item.repo}`);
  }
  // only an open run follows a rename (`backlog branch` moves those): a finished run's branch is the one it worked on
  if (runIsOpen(run) && run.branch && item.branch && run.branch !== item.branch) {
    problems.push(`${label} typed branch ${run.branch}, its card ${item.id} is on ${item.branch}`);
  }
  if (run.result?.card && run.result.card !== run.card) {
    problems.push(`${label} finished naming ${run.result.card}, but it started on ${run.card}`);
  }
  return problems;
}

/** Whether a card is being worked: started, or a work run on it is open. */
const isWorked = (item: BacklogItem, agents: LedgerAgent[]): boolean => {
  const run = workAgent(item, agents);
  return item.state === 'started' || (!!run && runIsOpen(run));
};

/** A run still open with no sign of life inside its kind's limit (24 hours; a working storyteller's 1). */
function silentProblems(agent: LedgerAgent, nowMs: number): string[] {
  return runIsOpen(agent) && runIsStale(agent, nowMs)
    ? [`${agentKey(agent)} is open and silent past its limit`]
    : [];
}

/** A card with two open author runs at once. */
function twoAuthorProblems(item: BacklogItem, agents: LedgerAgent[]): string[] {
  const open = agents.filter(
    (agent) => agent.card === item.id && agent.kind === 'author' && runIsOpen(agent),
  );
  return open.length > 1
    ? [`${item.id} has ${open.length} open author runs (${open.map(agentKey).join(', ')})`]
    : [];
}

/**
 * The cards being worked that carry no branch, one line each, for `once-upon doctor`: the board joins a card to its worktree,
 * PR and story by the card's branch, so a card with none is joined to nothing. A dispatch always names a branch, so this is an
 * old row, or a run started on a branchless card with no `--branch`. A dropped, someday or landed card is exempt.
 */
export function cardBranchProblems(items: BacklogItem[], agents: LedgerAgent[] = []): string[] {
  return items
    .filter((item) => !isClosed(item) && !isSomeday(item) && !item.branch && isWorked(item, agents))
    .map((item) => `${item.id} has no branch (worked): backlog branch ${item.id} <branch>`);
}

/**
 * The duplicates a join at write time would have prevented, one per pair, for `once-upon doctor`: a backlog card with a branch and
 * no run and no drop, and a stored agent card (an `ic_` one, or any a run made) with a run on its repo and branch that was live when the backlog card was
 * added (a run open, or the card added no later than the last run's activity). A card added after that work ended, on a branch
 * name it reused, is its own. Each carries the `backlog drop ID --into CARD` that merges the pair; nothing is merged here.
 */
export function duplicateCardProblems(
  items: BacklogItem[],
  agents: LedgerAgent[],
  stored: BacklogItem[] = items,
): string[] {
  const taken = new Set<string>();
  const problems: string[] = [];
  const twins = items.filter(
    (item) =>
      !isClosed(item) && !!item.branch && !isSomeday(item) && runsOf(item, agents).length === 0,
  );
  for (const card of stored) {
    const listed = isListed(card);
    const runs = listed || isDropped(card) ? [] : runsOf(card, agents);
    if (!runs.length) {
      continue;
    }
    const open = runs.some(runIsOpen);
    const lastEnd = Math.max(...runs.map((run) => lastActivity(run)?.getTime() ?? 0));
    const twin = twins.find(
      (item) =>
        !taken.has(item.id) &&
        (open || Date.parse(item.added_at) <= lastEnd) &&
        runs.some(
          (run) =>
            (run.result?.branch ?? run.branch) === item.branch &&
            (item.repo ? sameRepo(run.repo, item.repo) : !run.repo),
        ),
    );
    if (twin) {
      taken.add(twin.id);
      problems.push(
        `${twin.id} and ${card.id} are one piece of work on ${twin.branch}: once-upon backlog drop ${twin.id} --into ${card.id}`,
      );
    }
  }
  return problems;
}
