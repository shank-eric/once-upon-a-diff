import { runIsStale, isTestingHelper } from '../../../records/agents/events.ts';
import { isStoryteller, lastActivity, type LedgerAgent } from '../../../records/agents/ledger.ts';
import { resetAtMs, shippedAt } from '../cards/state.ts';
import { isWorkRun, isResearchRun, isSupersededRun } from '../cards/runs.ts';
import {
  msOf,
  type PhaseFacts,
  NEXT_ROW,
  type PhaseVerdict,
  isOpenRun,
  onlyPlans,
  phaseOf,
  tooOld,
  isCriticOwed,
  hasOpenPr,
} from './phase-facts.ts';
import { endedBadly } from './rows-built.ts';

/** Row 1: a work run is open. */
export function rowOpenWork(facts: PhaseFacts): PhaseVerdict {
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
export function rowLanded({ item, nowMs, doneHours }: PhaseFacts): PhaseVerdict {
  const landedMs = shippedAt(item, undefined, nowMs);
  if (landedMs === null) {
    return NEXT_ROW;
  }
  return tooOld(landedMs, nowMs, doneHours) ? null : phaseOf('done', '7', landedMs);
}

/** Row 1r: a research card with a research run open: running is Working, waiting (a question) is Waiting. */
export function rowOpenResearch({ item, runs }: PhaseFacts): PhaseVerdict {
  const open = runs.find(
    (run) => isResearchRun(run) && isOpenRun(run) && !isSupersededRun(run, runs),
  );
  if (!item.research || !open) {
    return NEXT_ROW;
  }
  return phaseOf(open.state === 'waiting' ? 'waiting' : 'working', '1r', null);
}

/** Row 1b: set aside (a reopen or someday) after every run on the card, a beat included: back in Backlog. */
export function rowParked({ item, runs, latestWork }: PhaseFacts): PhaseVerdict {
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
  return phaseOf('backlog', '1b', parkedMs, endedBadly(latestWork));
}

/** Row 2: a critic is open. */
export function rowOpenCritic({ critics, runs, alive }: PhaseFacts): PhaseVerdict {
  // a critic a later critic outlived is not shown, so its open question holds nothing
  return critics.some((run) => alive(run) && !isSupersededRun(run, runs))
    ? phaseOf('checks', '2', null)
    : NEXT_ROW;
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
export function rowStoryteller({ runs, alive }: PhaseFacts): PhaseVerdict {
  const live = runs.filter((run) => isStoryteller(run) && alive(run));
  if (live.some(holdsWaiting)) {
    return phaseOf('waiting', '3b', null);
  }
  return live.some((run) => run.state === 'running') ? phaseOf('checks', '3b', null) : NEXT_ROW;
}

/** Row 3c: a built card with a helper running with a beat in the last hour. */
export function rowHelper({ runs, nowMs, built }: PhaseFacts): PhaseVerdict {
  const testing = runs.some((run) => isTestingHelper(run, nowMs));
  return built && testing ? phaseOf('checks', '3c', null) : NEXT_ROW;
}

/** No work run and not started on a branch: nothing to say. */
export function rowNothing({ latestWork, built, runs, item, ready }: PhaseFacts): PhaseVerdict {
  // a card whose only work run is a finished plan has nothing built either: it keeps its own state, unless row 6's open PR holds it
  const planOnly = onlyPlans(runs) && !hasOpenPr(item, ready);
  return (!latestWork || planOnly) && !built ? undefined : NEXT_ROW;
}
