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

/** A run parked on a question, plan or story review waits on a person, so it keeps STALE_MS whatever its kind. */
export const staleAfterMs = (agent: { kind?: string | null; state?: string | null }): number =>
  agent.kind === 'storyteller' && isSweptRunState(agent.state) ? STORYTELLER_STALE_MS : STALE_MS;

/** One owner for "is this run live": `staleAfterMs` (an hour for a working storyteller, else STALE_MS); QUIET_MS is the sweep's and the dead-runs stage's (ADR-26). */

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
