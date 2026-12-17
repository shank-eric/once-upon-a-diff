import { isSilentPast } from '@once-upon-a-diff/terms/run-windows';
import { STALE_MS } from '../../../records/agents/events.ts';
import {
  findingsLeftForReader,
  isAcked,
  type LedgerAgent,
} from '../../../records/agents/ledger.ts';
import { readyColumn } from '../ready.ts';
import { isSomeday } from '../cards/state.ts';
import { isWorkRun } from '../cards/runs.ts';
import {
  msOf,
  type PhaseFacts,
  NEXT_ROW,
  type PhaseVerdict,
  madeCommit,
  phaseOf,
  tooOld,
  isCriticOwed,
  hasOpenPr,
} from './phase-facts.ts';

/**
 * Whether the work after a critic's findings was never finished: a done work run since the critic ended would have been the
 * fix. A failed or stopped fix round is not, so the findings are still due.
 */
export const fixesStillDue = ({ latestCritic, runs }: PhaseFacts): boolean =>
  latestCritic?.state === 'done' &&
  (latestCritic.findings ?? 0) > 0 &&
  !runs.some(
    (run) =>
      isWorkRun(run) &&
      run.state === 'done' &&
      (msOf(run.ended) ?? 0) > (msOf(latestCritic.ended) ?? 0),
  );

const isUnackedFailure = (run: LedgerAgent, item: PhaseFacts['item']): boolean =>
  run.state === 'failed' && !isAcked(run) && !isSomeday(item);

export const endedBadly = (run: LedgerAgent): boolean =>
  run.state === 'failed' || run.state === 'stopped';

/** Findings that lapsed or were left for the reader stay a tag on rows 5a/6, not Agent checks again. */
function fixesDueAfterFailure(facts: PhaseFacts, ended: number | null): PhaseVerdict {
  const open = openFindings(facts);
  return fixesStillDue(facts) && open !== 'left' && open !== 'lapsed'
    ? phaseOf('checks', '4', ended)
    : NEXT_ROW;
}

/** Row 3: the latest work run failed or stopped. */
export function rowFailed(facts: PhaseFacts): PhaseVerdict {
  const { item, latestWork, built, runs } = facts;
  if (!latestWork) {
    return NEXT_ROW;
  }
  // a card you set aside (someday) after its failure is dealt with: it goes back to Backlog, as an acked one does
  if (isUnackedFailure(latestWork, item)) {
    return phaseOf('error', '3', msOf(latestWork.ended));
  }
  if (!endedBadly(latestWork)) {
    return NEXT_ROW;
  }
  // an acknowledged or stopped run does not demote work that was built: the card goes on to rows 5 and 6 (or 4, when the
  // fix round that failed left findings due). Built needs a commit on a run (an earlier hand-back or the sweep's record)
  if (built && !isSomeday(item) && runs.some(madeCommit)) {
    return fixesDueAfterFailure(facts, msOf(latestWork.ended));
  }
  return phaseOf('backlog', '3', msOf(latestWork.ended), true);
}

/**
 * What the latest critic's findings stand as: `fresh` (owed a fix: row 4), `left` (`agent left` marked them for the reader) or
 * `lapsed` (silent past STALE_MS, never handled). Left and lapsed stand until a done work run or a later critic comes after;
 * a failed or stopped fix round does not clear them: it leaves the tag (rows 5a/6), not row 4.
 */
export function openFindings(facts: PhaseFacts): 'fresh' | 'left' | 'lapsed' | undefined {
  const { latestCritic: critic, when, nowMs } = facts;
  if (!hasFindings(critic)) {
    return undefined;
  }
  const stale = staleKind(critic, nowMs);
  if (stale) {
    return fixesStillDue(facts) ? stale : undefined;
  }
  return (when ?? 0) <= (msOf(critic.ended) ?? 0) ? 'fresh' : undefined;
}

const hasFindings = (critic: LedgerAgent | undefined): critic is LedgerAgent =>
  critic?.state === 'done' && (critic.findings ?? 0) > 0;

function staleKind(critic: LedgerAgent, nowMs: number): 'left' | 'lapsed' | undefined {
  if (findingsLeftForReader(critic)) {
    return 'left';
  }
  return isSilentPast(msOf(critic.ended) ?? nowMs, nowMs, STALE_MS) ? 'lapsed' : undefined;
}

/** Row 4: fixes are due. */
export function rowFixesDue(facts: PhaseFacts): PhaseVerdict {
  const { latestCritic } = facts;
  return latestCritic && openFindings(facts) === 'fresh'
    ? phaseOf('checks', '4', msOf(latestCritic.ended))
    : NEXT_ROW;
}

/** Row 5: built, and no critic has passed. */
export function rowNoCritic(facts: PhaseFacts): PhaseVerdict {
  return facts.built && isCriticOwed(facts) ? phaseOf('checks', '5', facts.when) : NEXT_ROW;
}

/** Row 5a: built and checked, and waiting for another card: no agent has work left, so it is On hold. */
export function rowWaitsFor({ built, waits, when }: PhaseFacts): PhaseVerdict {
  return built && waits ? phaseOf('hold', '5a', when) : NEXT_ROW;
}

/** Row 6: built, or on a branch with an open PR. */
export function rowBuilt({ item, built, ready, skipsReview, when }: PhaseFacts): PhaseVerdict {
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
export function rowDone({ item, when, nowMs, doneHours }: PhaseFacts): PhaseVerdict {
  // an open card on a branch that was never built (a finished planner): its runs decide nothing, so it stays in Backlog
  if (item.branch && item.state === 'open') {
    return undefined;
  }
  return tooOld(when, nowMs, doneHours) ? null : phaseOf('done', '7', when);
}
