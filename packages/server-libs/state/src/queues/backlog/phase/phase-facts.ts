import type { BoardColumn } from '@once-upon-a-diff/contracts/types';
import { isEndState } from '@once-upon-a-diff/contracts/files/agent-states';
import { runIsLive, runIsOpen } from '../../../records/agents/events.ts';
import { isCritic, type LedgerAgent } from '../../../records/agents/ledger.ts';
import type { ReadyFacts } from '../ready.ts';
import type { BacklogItem } from '../types.ts';
import { isShippedPast } from '../cards/state.ts';
import { isWorkRun } from '../cards/runs.ts';
import type { CardPhase, PhaseRow } from './types.ts';

export const msOf = (date: Date | null | undefined): number | null =>
  date ? date.getTime() : null;

/** What `cardPhase` may be told beyond the item and its runs: what is known of the branch, the repo's review setting, and the Done hours. */
export interface PhaseOptions {
  ready?: ReadyFacts;
  skipsReview?: boolean;
  waits?: boolean;
  doneHours?: number;
}

/** What the rows read of a card: its runs, how old they are and whether it is built. */
export interface PhaseFacts {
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
export const NEXT_ROW = Symbol('next row');
export type PhaseVerdict = CardPhase | null | undefined | typeof NEXT_ROW;

/** The open-run rule under the name the rows read as prose. */
export const isOpenRun = runIsOpen;

/** A work run that finished as a plan: done with no commit and no branch it made, its last state before the finish `plan` (older rows: an outcome that says "plan"). */
const isPlanRun = (run: LedgerAgent): boolean =>
  run.state === 'done' &&
  !run.result?.commit &&
  !run.result?.branch &&
  !run.uncommitted &&
  (run.planned === true || /^plan\b/i.test(run.outcome ?? ''));

/** Whether the card's work runs are all plans (and there is one): a plan stop is not a build. */
export const onlyPlans = (runs: LedgerAgent[]): boolean => {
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
export const madeCommit = (run: LedgerAgent): boolean =>
  isWorkRun(run) && isEndState(run.state) && !!run.result?.commit;

export function phaseFacts(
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

export const phaseOf = (
  column: BoardColumn,
  row: PhaseRow,
  when: number | null,
  tried = false,
): CardPhase => ({ column, when, tried, row });

export const tooOld = (when: number | null, nowMs: number, hours: number) =>
  when !== null && isShippedPast(when, nowMs, hours);

/** Whether a built card's critic is owed: none has passed (none yet, or the latest failed, stopped or died) and none is skipped. */
export function isCriticOwed({
  latestCritic,
  item,
}: Pick<PhaseFacts, 'latestCritic' | 'item'>): boolean {
  const unchecked = !latestCritic || latestCritic.state !== 'done';
  return unchecked && !item.critic_skipped;
}

/** An open PR on the card's branch. */
export function hasOpenPr(item: Pick<BacklogItem, 'branch'>, ready: PhaseFacts['ready']): boolean {
  return !!item.branch && ready.pr === 'open';
}
