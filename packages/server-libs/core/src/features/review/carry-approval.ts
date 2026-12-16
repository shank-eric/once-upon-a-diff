/**
 * A rebase, a deploy fix or a conflict fix carries the approval; new work clears it. Approving a local story names the
 * head it approved, and a rebase changes that. A start of an author's build or of a fixer without `--rebase`, `--deploy-fix`
 * or `--conflict-fix` deletes the card's story approval (`clearForNewWork`, called by dispatch, `agent start` and `fixed`),
 * so a fix on top of an approved story is reviewed again. When a fixer's run on the card finishes `--commit` at the tip of
 * the story's branch, the approval moves to that commit, with `carried` recording where it came from (`via: 'rebase'`
 * when it was a rebase). The approval is the one you gave: `at` stays, so APPROVED_DAYS counts from it.
 *
 * It carries only when all hold: the run's role is `fixer` (the start row keeps it; an older run has none and never
 * carries), it is done, it names a card with a branch and repo, that card's newest local story has an approval
 * (current, or `lapsed` because the background check saw the new tip first) under APPROVED_DAYS, and the commit is the
 * tip of the ref the story follows and not the commit approved, and one of these:
 * - a conflict fix (`conflict_fix` on the run: it resolves a conflict with another approved branch; a deploy fix does the
 *   same for a failed deploy): the approved commit is behind the tip and every commit between them was made since the run
 *   started (a commit by someone else is not the fixer's to carry). A plain fixer's commit on top carries nothing;
 * - a rebase: the approved commit is not behind the tip, and the commits from the tip's new base (its merge-base with the
 *   story's base ref: the `base` the story was told over when that is a branch or ref, else origin's default branch or
 *   main/master) to the tip, all made since the run started, are the approved commits (those between the approval's
 *   `base_oid` and its `head_oid`) one for one, in order: the same change for each (stories/src/same-change.ts, the follow's and
 *   landing's rule too: a lockfile both commits modify is not compared), or, when a conflict
 *   was resolved and a patch-id differs, the same number of commits with the same subjects, but only when the base moved
 *   (the new base is not the approval's `base_oid`) in the run's own rebase (it started at the approved commit or past it): an amend in place on the same base that changes the code carries nothing, except for a deploy fix or conflict fix run, which amends and keeps its approval. A rebase that drops, adds or
 *   rewords a commit carries nothing. A branch stacked on another unlanded branch has its own commits at the top of the
 *   tip, whatever lies under them: the approved count of commits below the tip counts as the new base too.
 * A conflict fix carries only while the approval is unspent: once the approved commit is on origin (`origin/<branch>`, the push of
 * that round), a commit after it is a later round of the card (state/queues/backlog/round.ts) and is approved on its own, so
 * nothing carries. The rules (what counts, lapsed, carried, pushed) are stories/src/story-state.ts; this file moves the approval. A rebase still
 * carries after a push: the approved commits are the same, on a new base.
 * An undone approval is gone, so there is nothing to carry. A story pinned to the commits it was told over
 * (`--head <branch>`) keeps its head, so `carried.from` is the first approved commit: `approvalOf` counts the approval
 * for the story at that head too. The default branch merged on top, every commit a clean merge git itself would make (`isPlainMergeOn`), also carries it (`via: 'merge'`). A rebase done outside a fixer run is carried by hand (`carryApprovalByHand`, `via: 'manual'`).
 */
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
} from './carry-steps.ts';

export {
  baseRefs,
  patchIdOr,
  approvableTip,
  rebasedOnto,
  type RebasedOntoOptions,
} from './carry-rebase.ts';
export {
  carryApprovalByHand,
  carryRebasedApproval,
  isPlainMergeOn,
  plainMergeVerdict,
} from './carry-move.ts';
export { approvedCommitOf, clearForNewWork, retellOwed } from './carry-story.ts';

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
