import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import type { LedgerAgent } from '../../records/agents/ledger.ts';

export const SETTLE_RULES = ['C4', 'C5', 'C3', 'C1', 'C2'] as const;
export type SettleRule = (typeof SETTLE_RULES)[number];
export const isSettleRule = (value: string): value is SettleRule =>
  (SETTLE_RULES as readonly string[]).includes(value);

export const SETTLE_RULE_TEXT: Record<SettleRule, string> = {
  C4: 'its PR ended',
  C5: 'a duplicate of a landed card',
  C3: 'its branch is settled',
  C1: 'a finished helper record',
  C2: 'it never ran',
};

export const SETTLE_COOL_OFF_MS = DAY_MS;

export type PrEnd =
  | { state: 'merged'; at: string | null }
  | { state: 'closed'; at: string | null }
  | { state: 'open' };

/** A PR that ended this long before a card was made still counts as the card's (a keeper's card is made just after a merge). */
export const SETTLE_PR_SLACK_MS = 5 * 60 * 1000;

export interface BranchFact {
  state: 'settled' | 'live' | 'unknown';
  why: string;
}

export interface SettleFacts {
  nowMs: number;
  coolOffMs: number;
  runs: LedgerAgent[];
  liveSession: boolean;
  pr: () => PrEnd | null;
  twin: () => string | null;
  branch: () => BranchFact;
  /** why a linked worktree of the card's on disk (its stored path, or one on its branch) blocks closing it, else null */
  worktree: () => string | null;
  /** the story is on disk and not approved: closing the card would hide it */
  storyBlocks: () => boolean;
}

export type SettleOutcome =
  | {
      kind: 'close';
      rule: SettleRule;
      action: 'drop' | 'done';
      why: string;
      /** the recorded fact's own time: the merge, or the last run's end */
      factAt: string | null;
    }
  | { kind: 'offer'; why: string }
  | { kind: 'keep'; why: string };

export type Close = Extract<SettleOutcome, { kind: 'close' }>;
export type RuleAnswer = Close | string | null;
