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
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import { UNKNOWN_READY } from './ready.ts';
import { isUncheckedConflictFix } from './unchecked-fix.ts';
import { shippedHours } from './card-state.ts';
import { openFindings } from './phase-rows-built.ts';
import { NEXT_ROW, phaseFacts } from './phase-facts.ts';
import type { PhaseFacts, PhaseOptions, PhaseVerdict } from './phase-facts.ts';
import type { CardPhase } from './phase-types.ts';
import {
  rowFailed,
  rowFixesDue,
  rowNoCritic,
  rowWaitsFor,
  rowBuilt,
  rowDone,
} from './phase-rows-built.ts';
import {
  rowOpenWork,
  rowLanded,
  rowOpenResearch,
  rowParked,
  rowOpenCritic,
  rowStoryteller,
  rowHelper,
  rowNothing,
} from './phase-rows.ts';
import type { BacklogItem } from './types.ts';

export * from './card-runs.ts';
export * from './phase-types.ts';
export { holdsWaiting, isDeadQuestion } from './phase-rows.ts';
export { isBuilt } from './phase-facts.ts';
export type { PhaseOptions } from './phase-facts.ts';
export { cardRunProblems, cardBranchProblems, duplicateCardProblems } from './run-problems.ts';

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
