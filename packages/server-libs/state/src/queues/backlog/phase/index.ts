/** Everything about a card's work is read from the runs that name it (ADR-25); a run with no `card` is read by nothing here. */
import type { LedgerAgent } from '../../../records/agents/ledger.ts';
import { UNKNOWN_READY } from '../ready.ts';
import { isUncheckedConflictFix } from '../unchecked-fix.ts';
import { shippedHours } from '../cards/state.ts';
import { openFindings } from './rows-built.ts';
import { NEXT_ROW, phaseFacts } from './phase-facts.ts';
import type { PhaseFacts, PhaseOptions, PhaseVerdict } from './phase-facts.ts';
import type { CardPhase } from './types.ts';
import {
  rowFailed,
  rowFixesDue,
  rowNoCritic,
  rowWaitsFor,
  rowBuilt,
  rowDone,
} from './rows-built.ts';
import {
  rowOpenWork,
  rowLanded,
  rowOpenResearch,
  rowParked,
  rowOpenCritic,
  rowStoryteller,
  rowHelper,
  rowNothing,
} from './rows.ts';
import type { BacklogItem } from '../types.ts';

export * from '../cards/runs.ts';
export * from './types.ts';
export { holdsWaiting, isDeadQuestion } from './rows.ts';
export { isBuilt } from './phase-facts.ts';
export type { PhaseOptions } from './phase-facts.ts';
export { cardRunProblems, cardBranchProblems, duplicateCardProblems } from '../run-problems.ts';

/** First row that fits wins (PHASE_ROWS in types.ts, ADR-25); a critic done with no findings count (an old row) reads as a pass. */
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
