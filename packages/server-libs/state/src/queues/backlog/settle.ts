/**
 * What closes a stored card an agent, session, PR or story made (`once-upon card settle`, ADR-29). Five rules, tried in order; each card
 * is closed by the first that fits, and nothing closes a card of the Backlog list (a card someone added). The facts a rule needs are
 * passed in as functions, so git, GitHub and the story folders are only asked about a card a rule could close.
 *   C4 its recorded PR ended after the card's work began: merged is `done` at GitHub's merge time, closed unmerged is a drop
 *   C5 a story card that duplicates a card of the same repo, branch and story that landed before it was made
 *   C3 its branch is settled (gone, or merged), every run finished done and its story is gone or approved
 *   C1 an agent card whose runs all finished done as helper or research runs: it holds no branch, PR, story or attach
 *   C2 an agent card no run names and that holds no branch, PR, story or attach
 * A card with a PR that is open, or whose end GitHub has not said, is only offered, whichever rules are named; C3 also offers a card with a linked
 * worktree on disk. A card closes only when it is not on hold or someday, no run of it is open, its launching session is not live, its last run (or its
 * making) is older than the cool-off, and no failed run of it is unacknowledged. A card a guard holds back is kept; one no rule closes is offered.
 */
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { isAcked, type LedgerAgent } from '../../records/agents/ledger.ts';
import { runIsOpen } from '../../records/agents/events.ts';
import { endedBefore, workBeganAt } from './landing/merged.ts';
import { isAttached, isClosed, isListed, isOnHold, isSomeday } from './cards/state.ts';
import type { BacklogItem } from './types.ts';

import {
  SETTLE_PR_SLACK_MS,
  SETTLE_RULES,
  type Close,
  type RuleAnswer,
  type SettleFacts,
  type SettleOutcome,
  type SettleRule,
} from './settle-types.ts';

export {
  SETTLE_COOL_OFF_MS,
  SETTLE_PR_SLACK_MS,
  SETTLE_RULE_TEXT,
  SETTLE_RULES,
  isSettleRule,
} from './settle-types.ts';
export type { BranchFact, PrEnd, SettleFacts, SettleOutcome, SettleRule } from './settle-types.ts';

const finishedDone = (run: LedgerAgent) => run.state === 'done';
const lastEnd = (runs: LedgerAgent[]): string | null => {
  const times = runs.flatMap((run) => (run.ended ? [run.ended.getTime()] : []));
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
};

function lastActivityMs(item: BacklogItem, runs: LedgerAgent[]): number {
  const times = runs.flatMap((run) =>
    [run.ended, run.lastEvent, run.started].flatMap((date) => (date ? [date.getTime()] : [])),
  );
  return times.length ? Math.max(...times) : Date.parse(item.added_at);
}

function keptBecause(item: BacklogItem, facts: SettleFacts): string | null {
  if (isClosed(item)) {
    return 'closed';
  }
  if (isListed(item)) {
    return 'a listed card';
  }
  if (isOnHold(item)) {
    return 'on hold';
  }
  if (isSomeday(item)) {
    return 'someday';
  }
  if (facts.runs.some(runIsOpen)) {
    return 'a run is open';
  }
  if (facts.liveSession) {
    return 'its session is live';
  }
  const idle = facts.nowMs - lastActivityMs(item, facts.runs);
  return Number.isFinite(idle) && idle >= facts.coolOffMs ? null : 'inside the cool-off';
}

const holdsWork = (item: BacklogItem): boolean =>
  isFeatureBranch(item.branch) || !!item.pr || !!item.story || isAttached(item);

const close = (
  rule: SettleRule,
  action: Close['action'],
  why: string,
  factAt: string | null,
): Close => ({
  kind: 'close',
  rule,
  action,
  why,
  factAt,
});

/** Why a card with a PR waits for a person: the PR is open, or GitHub has not said how it ended. Before every rule, whichever are named. */
function prUnsettled(item: BacklogItem, facts: SettleFacts): string | null {
  if (!item.pr) {
    return null;
  }
  const end = facts.pr();
  if (!end) {
    return 'GitHub has not said how its PR ended';
  }
  return end.state === 'open' ? 'its PR is open' : null;
}

/** Whether the PR ended before the card's work began (MergeLander's rule, with a little slack): a branch name used again. */
function endedBeforeCard(item: BacklogItem, facts: SettleFacts, endedAt: string): boolean {
  const began = workBeganAt(item, facts.runs) ?? Date.parse(item.added_at);
  return endedBefore(endedAt, began - SETTLE_PR_SLACK_MS);
}

function closesOnPr(item: BacklogItem, facts: SettleFacts): RuleAnswer {
  const end = item.pr ? facts.pr() : null;
  if (!end || end.state === 'open') {
    return null;
  }
  if (!end.at) {
    return 'when its PR ended is not known';
  }
  if (endedBeforeCard(item, facts, end.at)) {
    return "its PR ended before the card's work began";
  }
  if (end.state === 'merged') {
    return close('C4', 'done', `PR #${item.pr} merged`, end.at);
  }
  return facts.storyBlocks()
    ? 'its PR closed unmerged but its story is on disk and not approved'
    : close('C4', 'drop', `PR #${item.pr} closed unmerged`, end.at);
}

function closesDuplicate(item: BacklogItem, facts: SettleFacts): RuleAnswer {
  if (item.source !== 'story' || !item.story) {
    return null;
  }
  const twin = facts.twin();
  if (!twin) {
    return null;
  }
  return facts.storyBlocks()
    ? `a duplicate of ${twin}, but its story is on disk and not approved`
    : close('C5', 'drop', `duplicate of ${twin}, which landed first`, null);
}

function closesSettledBranch(item: BacklogItem, facts: SettleFacts): RuleAnswer {
  if (!isFeatureBranch(item.branch)) {
    return null;
  }
  if (!facts.runs.every(finishedDone)) {
    return 'a run did not finish done';
  }
  const worktree = facts.worktree();
  if (worktree) {
    return worktree;
  }
  const branch = facts.branch();
  if (branch.state !== 'settled') {
    return branch.why;
  }
  return facts.storyBlocks()
    ? 'its story is on disk and not approved'
    : close('C3', 'drop', branch.why, lastEnd(facts.runs));
}

const RECORD_KINDS = ['helper', 'research'];

function closesFinishedRecord(item: BacklogItem, facts: SettleFacts): RuleAnswer {
  if (item.source !== 'agent' || !facts.runs.length) {
    return null;
  }
  if (!facts.runs.every(finishedDone)) {
    return 'a run did not finish done';
  }
  if (!facts.runs.every((run) => RECORD_KINDS.includes(run.kind ?? ''))) {
    return 'a run is not a helper or research run';
  }
  return holdsWork(item)
    ? 'it holds a branch, PR, story or attach'
    : close('C1', 'drop', 'only a record of finished helper runs', lastEnd(facts.runs));
}

function closesNeverRan(item: BacklogItem, facts: SettleFacts): RuleAnswer {
  if (item.source !== 'agent' || facts.runs.length) {
    return null;
  }
  return holdsWork(item)
    ? 'it holds a branch, PR, story or attach'
    : close('C2', 'drop', 'no run names it', null);
}

const RULES: Record<SettleRule, (item: BacklogItem, facts: SettleFacts) => RuleAnswer> = {
  C4: closesOnPr,
  C5: closesDuplicate,
  C3: closesSettledBranch,
  C1: closesFinishedRecord,
  C2: closesNeverRan,
};

/** What the sweep does with one card under the rules named: closes it by the first rule that fits, offers it with the reason the nearest rule gave, or keeps it. */
export function settleFor(
  item: BacklogItem,
  facts: SettleFacts,
  rules: readonly SettleRule[] = SETTLE_RULES,
): SettleOutcome {
  const kept = keptBecause(item, facts);
  if (kept) {
    return { kind: 'keep', why: kept };
  }
  if (facts.runs.some((run) => run.state === 'failed' && !isAcked(run))) {
    return { kind: 'offer', why: 'a failed run is not acknowledged' };
  }
  const unsettled = prUnsettled(item, facts);
  if (unsettled) {
    return { kind: 'offer', why: unsettled };
  }
  let offer: string | null = null;
  for (const rule of SETTLE_RULES.filter((one) => rules.includes(one))) {
    const answer = RULES[rule](item, facts);
    if (typeof answer === 'string') {
      offer ??= answer;
    } else if (answer) {
      return answer;
    }
  }
  return { kind: 'offer', why: offer ?? 'no rule fits it' };
}
