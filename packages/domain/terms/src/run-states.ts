/* contracts' `OPEN_STATES` is a different list. */

/** Every state a run's ledger line can be in. */
export type RunState = 'running' | 'waiting' | 'plan' | 'fixing' | 'done' | 'failed' | 'stopped';

/** A run still going: running, at a gate (plan), fixing, or waiting on a question or a story review. */
export const RUN_OPEN: readonly RunState[] = ['running', 'waiting', 'plan', 'fixing'];

/** A run doing work now: open and not parked at a question or a review (waiting). It holds a slot and covers a tip. */
export const RUN_WORKING: readonly RunState[] = ['running', 'plan', 'fixing'];

/** A run that owes beats: a sweep or an auto-end closes it. One parked on a person (waiting, plan) is never closed. */
export const RUN_SWEPT: readonly RunState[] = ['running', 'fixing'];

export const isOpenRunState = (state: string | null | undefined): boolean =>
  (RUN_OPEN as readonly (string | null | undefined)[]).includes(state);

export const isWorkingRunState = (state: string | null | undefined): boolean =>
  (RUN_WORKING as readonly (string | null | undefined)[]).includes(state);

export const isSweptRunState = (state: string | null | undefined): boolean =>
  (RUN_SWEPT as readonly (string | null | undefined)[]).includes(state);
