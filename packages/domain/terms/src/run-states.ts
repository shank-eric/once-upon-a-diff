/*
 * The states of a run in the agents ledger, and the three sets of them every rule asks about. One home, so a rule never
 * writes the list out again. (`OPEN_STATES` in the contracts' `files/agent-states.ts` is a different list: the five words a
 * `state` event may carry, `review` included. A run's own state is one of the seven here.)
 */

/** Every state a run's ledger line can be in. */
export type RunState = 'running' | 'waiting' | 'plan' | 'fixing' | 'done' | 'failed' | 'stopped';

/** A run still going: running, at a gate (plan), fixing, or waiting on a question or a story review. */
export const RUN_OPEN: readonly RunState[] = ['running', 'waiting', 'plan', 'fixing'];

/** A run doing work now: open and not parked at a question or a review (waiting). It holds a slot and covers a tip. */
export const RUN_WORKING: readonly RunState[] = ['running', 'plan', 'fixing'];

/** A run that owes beats: a sweep or an auto-end closes it. One parked on a person (waiting, plan) is never closed. */
export const RUN_SWEPT: readonly RunState[] = ['running', 'fixing'];

/** Whether a run state is open (a run still going). */
export const isOpenRunState = (state: string | null | undefined): boolean =>
  (RUN_OPEN as readonly (string | null | undefined)[]).includes(state);

/** Whether a run state is working (open, not waiting). */
export const isWorkingRunState = (state: string | null | undefined): boolean =>
  (RUN_WORKING as readonly (string | null | undefined)[]).includes(state);

/** Whether a run state is one a sweep or auto-end closes. */
export const isSweptRunState = (state: string | null | undefined): boolean =>
  (RUN_SWEPT as readonly (string | null | undefined)[]).includes(state);
