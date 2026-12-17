import {
  isOpenRunState,
  isSweptRunState,
  isWorkingRunState,
} from '@once-upon-a-diff/terms/run-states';
import {
  QUIET_MS,
  STALE_MS,
  STORYTELLER_STALE_MS,
  isSilentPast,
} from '@once-upon-a-diff/terms/run-windows';
import { lastActivity, type LedgerAgent } from './ledger.ts';

export { STALE_MS, QUIET_MS, STORYTELLER_STALE_MS };

/**
 * How long a run may stay silent before it is read as dead: an hour for a working storyteller, STALE_MS for the rest. A run
 * parked on a question, plan or story review waits on a person, not the agent, so it keeps STALE_MS whatever its kind.
 */
export const staleAfterMs = (agent: { kind?: string | null; state?: string | null }): number =>
  agent.kind === 'storyteller' && isSweptRunState(agent.state) ? STORYTELLER_STALE_MS : STALE_MS;

/**
 * The run clocks: one owner for "is this run live". Three windows, each with its own question:
 * - `staleAfterMs` (here): silent this long and an open run is left behind, so it holds no slot, covers no tip and takes no
 *   unnamed event. An hour for a working storyteller, STALE_MS (24 h) for every other kind and for any parked run. `runIsStale` / `runIsLive` /
 *   `runIsWorkingLive` read it; every "live run" rule calls them (registry, slots, implicit, landing, phase, the board).
 * - `QUIET_MS`: the sweep and the board's dead-runs stage judge a running or fixing run with a transcript by it, not by this.
 * - flat STALE_MS, by name, where the question is an age and not liveness: `forgotten()` (a parked run waits on a person, not
 *   the agent), a critic's findings lapsing after it ended (phase-rows-built.ts rowFixesDue), and the sweep's no-transcript rule.
 * A run with no sign of life at all counts as "now": live.
 */

/** Whether a run has been silent past its limit (staleAfterMs, by kind and state): pair it with runIsOpen / runIsWorking. */
export const runIsStale = (
  run: Parameters<typeof lastActivity>[0] & { kind?: string | null; state?: string | null },
  nowMs: number,
): boolean => isSilentPast(lastActivity(run)?.getTime() ?? nowMs, nowMs, staleAfterMs(run));

/** A helper that is running and has beaten within the storyteller's hour (every subagent beats on tool use, so an hour of silence is a dead one): an agent testing the card. */
export const isTestingHelper = (
  run: Parameters<typeof runIsStale>[0] & Pick<LedgerAgent, 'state'>,
  nowMs: number,
): boolean =>
  run.kind === 'helper' &&
  run.state === 'running' &&
  !isSilentPast(lastActivity(run)?.getTime() ?? nowMs, nowMs, STORYTELLER_STALE_MS);

/** Open and not stale: a run that is going. The one test every "live run" rule asks. */
export const runIsLive = (
  run: Parameters<typeof runIsStale>[0] & Pick<LedgerAgent, 'state'>,
  nowMs: number,
): boolean => runIsOpen(run) && !runIsStale(run, nowMs);

/** Working (running, plan, fixing) and not stale: holds a slot, blocks a second author, covers a branch tip. */
export const runIsWorkingLive = (
  run: Parameters<typeof runIsStale>[0] & Pick<LedgerAgent, 'state'>,
  nowMs: number,
): boolean => runIsWorking(run) && !runIsStale(run, nowMs);

const isOpen = (agent: Pick<LedgerAgent, 'state'>) => isOpenRunState(agent.state);

/** Whether a run is still going (running, at a gate, or waiting on a question or a story review). */
export const runIsOpen = isOpen;

/** Whether a run is open and not parked on a story review (that one outlives its session, so it says nothing about a folder in use). */
export const runIsOpenOffReview = (agent: Pick<LedgerAgent, 'state' | 'review'>): boolean =>
  isOpen(agent) && !agent.review;

/** Whether a run is doing work now: open and not parked at a question or a story review. */
export const runIsWorking = (agent: Pick<LedgerAgent, 'state'>): boolean =>
  isWorkingRunState(agent.state);

/**
 * Whether a run takes an event for it: the run is open (or its auto-finish is being replaced), and the event names no
 * other run (one with no run, or either side unnamed, is for this one).
 */
export function takesEvent(
  agent: Pick<LedgerAgent, 'state' | 'run'>,
  eventRun: string | null | undefined,
  replaces: boolean,
): boolean {
  const namesOtherRun = !!eventRun && !!agent.run && eventRun !== agent.run;
  return (isOpen(agent) || replaces) && !namesOtherRun;
}

/** Whether a finish's named card moves with its run when the run moves off `from`: only a finish that named that card does. */
export const movesWith = (named: string | null | undefined, from: string | null | undefined) =>
  !!named && named === from;
