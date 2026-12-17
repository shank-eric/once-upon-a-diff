// A fixer run's finished --commit carries the approval (ADR-25); carry-move.ts has the carries that need no run.
import { commitLog, changeDelta, isAncestor } from '@once-upon-a-diff/adapters/git';
import { sameCommitChange } from '@once-upon-a-diff/stories/same-change';
import { shortSha } from '@once-upon-a-diff/terms/text';
import type { Approval } from '@once-upon-a-diff/stories/story-state';
import { keepsApproval, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { moveApproval, toldBase } from './carry-move.ts';
import {
  amendsApproved,
  carryAmended,
  carryRebased,
  carryTarget,
  startedFromApproved,
  type CarryTarget,
} from './steps.ts';

export {
  baseRefs,
  patchIdOr,
  approvableTip,
  rebasedOnto,
  type RebasedOntoOptions,
} from './rebase.ts';
export {
  carryApprovalByHand,
  carryRebasedApproval,
  isPlainMergeOn,
  plainMergeVerdict,
} from './carry-move.ts';
export { approvedCommitOf, clearForNewWork, retellOwed } from './story.ts';

/** What a carry reports: where the approval went from and to, `via: 'rebase'` for a rebase, and the delta of a conflict fix or a rebase whose patches changed. */
export interface Carried {
  from: string;
  to: string;
  via?: 'rebase';
  delta?: Delta;
}

type Carry = { carried: Carried } | { why: string } | null;

/** The change an approval was given for, and the change at `tip` over `base`: what a carry compares. */
function deltaOf(
  repo: string,
  approval: Approval,
  now: { base: string | null; tip: string },
): Delta {
  const was = { base: approval.base_oid ?? approval.head_oid, head: approval.head_oid };
  return changeDelta(repo, was, { base: now.base ?? was.base, head: now.tip });
}

function strayStart(
  run: LedgerAgent,
  target: CarryTarget,
  told: string | undefined,
): string | null {
  const { repo, approval } = target;
  if (!amendsApproved(run) || startedFromApproved(repo, run, approval, told)) {
    return null;
  }
  return `the run started at ${shortSha(run.tip ?? '')}, not at the approved ${shortSha(approval.head_oid)}: earlier work nobody approved came first`;
}

function carriedOf(run: LedgerAgent, target: CarryTarget, rebasedBase: string | null): Carried {
  const { repo, approval, tip } = target;
  const changed =
    run.conflictFix ||
    (run.rebase && !!rebasedBase && !samePatches(repo, approval, rebasedBase, tip));
  return {
    from: approval.head_oid,
    to: tip,
    ...(rebasedBase && { via: 'rebase' as const }),
    ...(changed && { delta: deltaOf(repo, approval, { base: rebasedBase, tip }) }),
  };
}

/** The carry of a finished fixer run, or why a run that asked to keep the approval did not carry it (null: nothing to say). */
function tryCarry(home: string, run: LedgerAgent, now: number): Carry {
  const target = carryTarget(home, run, now);
  if (!target) {
    return null;
  }
  const { stories, entry, approval, repo, tip } = target;
  const refuse = (why: string): Carry => (keepsApproval(run) ? { why } : null);
  const told = toldBase(stories, entry.story.id);
  const stray = strayStart(run, target, told);
  if (stray) {
    return refuse(stray);
  }
  // only what the fixer's run committed: the approved commit is behind the tip, and nothing between was made before the run
  const since = Math.floor((run.started?.getTime() ?? Infinity) / 1000) * 1000;
  const basis = { ...target, run, told, since };
  const step = isAncestor(repo, approval.head_oid, tip) ? carryAmended(basis) : carryRebased(basis);
  if ('why' in step) {
    return refuse(step.why);
  }
  moveApproval({ stories, entry, approval, tip, rebasedBase: step.base, run: run.run ?? '', now });
  return { carried: carriedOf(run, target, step.base) };
}

/** Whether the commits from `base` to `tip` have the approved commits' patches one for one. */
function samePatches(repo: string, approval: Approval, base: string, tip: string): boolean {
  const approved = commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`]);
  const made = commitLog(repo, [`${base}..${tip}`]);
  return made.every((one, place) => sameCommitChange(repo, approved[place].sha, one.sha));
}

/** Carries the approval of the finished fixer run's story to its commit; returns where from and to, and `via: 'rebase'` for a rebase, or null when nothing carried. */
export function carryApproval(home: string, run: LedgerAgent, now = Date.now()): Carried | null {
  const carry = tryCarry(home, run, now);
  return carry && 'carried' in carry ? carry.carried : null;
}

type Delta = { files: number; added: number; deleted: number };

/** What a finished fixer run's caller says about its approval, and whether it carried: where it went, or why a run that asked to keep it did not; null when there is nothing to say. Moves the approval, so ask once. */
export function carryReport(
  home: string,
  run: LedgerAgent,
  now = Date.now(),
): { said: string; carried: boolean } | null {
  const carry = tryCarry(home, run, now);
  if (!carry) {
    return null;
  }
  return 'carried' in carry
    ? { said: carriedText(run, carry.carried), carried: true }
    : { said: `approval not carried (${run.name}): ${carry.why}`, carried: false };
}

/** What a caller says about a carry: where it went, and the delta beyond the approved change for a conflict fix (always unchecked by a critic then) or a rebase that changed the patches. */
export function carriedText(
  run: Pick<LedgerAgent, 'name' | 'conflictFix'>,
  carried: Carried,
): string {
  const route = `${shortSha(carried.from)} -> ${shortSha(carried.to)}`;
  if (!carried.delta) {
    return `approval carried ${route}${carried.via ? ` (${carried.via})` : ''}`;
  }
  const { files, added, deleted } = carried.delta;
  const beyond = `${files} files, +${added}/-${deleted} beyond ${shortSha(carried.from)}`;
  return run.conflictFix
    ? `approval carried (conflict fix ${run.name}): ${beyond}, not checked by a critic`
    : `approval carried ${route} (rebase ${run.name}): the patches differ from the approved ones, ${beyond}`;
}
