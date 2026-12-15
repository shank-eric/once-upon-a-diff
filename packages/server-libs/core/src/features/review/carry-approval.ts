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
import {
  commitLog,
  branchMovedPastAsync,
  branchesContaining,
  commitOf,
  defaultBranchBases,
  defaultBranchRefOf,
  changeDelta,
  isAncestor,
  mergeBase,
  patchId,
  revParse,
  mergeChainOf,
  type MergeChain,
} from '@once-upon-a-diff/adapters/git';
import { sameCommitChange } from '@once-upon-a-diff/stories/same-change';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { movedNow, refreshLocal } from '@once-upon-a-diff/stories/local-diff';
import {
  carriedApproval,
  carriedFrom,
  isApprovalPushed,
  isCarriableByFixer,
  isRebaseCarriable,
  readApproval,
  type Approval,
} from '@once-upon-a-diff/stories/story-state';
import type { CarryVia } from '@once-upon-a-diff/stories/review-record';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import type { LocalCommit } from '@once-upon-a-diff/contracts/types';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { keepsApproval, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { localEntries, type LocalEntry } from './story-lists.ts';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { updateReviewRecord } from './review-record.ts';
import { clearApproval } from './approve.ts';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/card-state';

const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** The refs the story's base may now be called by: the `base` it was told over when that is a ref (not a sha), then the default branch's local head and its resolved ref. */
export function baseRefs(repo: string, told: string | undefined): string[] {
  const found = defaultBranchRefOf(repo);
  return [
    ...(told && !SHA_RE.test(told) ? [told] : []),
    ...(found ? defaultBranchBases(found) : []),
  ];
}

/** Patch ids already computed, by repo and sha (a commit never changes): carry and the lapse note ask for the same ones. Failures and empty patches are not kept. */
const patchIds = new Map<string, string>();

export const patchIdOr = (repo: string, sha: string): string | null => {
  const key = `${repo}\0${sha}`;
  const known = patchIds.get(key);
  if (known !== undefined) {
    return known;
  }
  try {
    const id = patchId(repo, sha);
    if (id !== null) {
      if (patchIds.size >= 1000) {
        patchIds.clear();
      }
      patchIds.set(key, id);
    }
    return id;
  } catch {
    return null;
  }
};

/** What `rebasedOnto` reads: the repo, the new tip, the approved commits and the story's base. */
export interface RebasedOntoOptions {
  repo: string;
  tip: string;
  approved: LocalCommit[];
  told: string | undefined;
  since: number;
  patchesOnly?: boolean;
  tipFallback?: boolean;
  /** With `tipFallback`: the story's own head ref, off which the `tip~N` base must sit (see `isParentBase`). */
  ownRef?: string;
  /** The approval's base: commits sitting on it (an amend in place, the base not moved) match by patch only. */
  unmovedBase?: string | null;
}

/**
 * Whether `base` (the `tip~N` commit) is a parent branch's, not a commit of the branch itself: with no `ownRef` any
 * base counts; else it must be on the story's told ref or on a local branch other than `ownRef`.
 */
function isParentBase(
  repo: string,
  base: string,
  told: string | undefined,
  ownRef: string | undefined,
): boolean {
  if (!ownRef) {
    return true;
  }
  const own = ownRef.replace(/^refs\/heads\//, '');
  if (told && !SHA_RE.test(told) && told.replace(/^refs\/heads\//, '') !== own) {
    if (isAncestor(repo, base, told)) {
      return true;
    }
  }
  return branchesContaining(repo, base).some((name) => name !== own);
}

/**
 * Where the branch's own commits now start when `tip` is a rebase of the commits approved (`approved` newest first, from
 * the approval's base to its head), made since `since`; null when it is not. A fixer's own rebase that conflicted may keep
 * the subjects with other patches; `patchesOnly` refuses that, for a caller that needs the same code. `tipFallback` false drops the `tip~N` base, so a hand rebase cannot carry a commit added below the
 * approved ones: the base must come from the story's base ref or main/master.
 */
export function rebasedOnto({
  repo,
  tip,
  approved,
  told,
  since,
  patchesOnly = false,
  tipFallback = true,
  ownRef,
  unmovedBase,
}: RebasedOntoOptions): string | null {
  // the story's base ref and main/master first; then wherever the branch's own commits sit, so a branch stacked on
  // another unlanded branch (its merge-base with main is that branch's commits further down) carries too
  const bases: string[] = [];
  for (const ref of new Set(baseRefs(repo, told))) {
    try {
      bases.push(mergeBase(repo, ref, tip));
    } catch {
      // the ref is not here
    }
  }
  if (approved.length && tipFallback) {
    try {
      const below = revParse(repo, `${tip}~${approved.length}`);
      if (isParentBase(repo, below, told, ownRef)) {
        bases.push(below);
      }
    } catch {
      // fewer commits than were approved
    }
  }
  for (const base of new Set(bases)) {
    const made = commitLog(repo, [`${base}..${tip}`]);
    if (
      !made.length ||
      made.length !== approved.length ||
      made.some((one) => !(Date.parse(one.at) >= since))
    ) {
      continue;
    }
    const samePatches = made.every((one, place) =>
      sameCommitChange(repo, approved[place].sha, one.sha),
    );
    if (
      samePatches ||
      (!patchesOnly &&
        base !== unmovedBase &&
        made.every((one, place) => one.subject === approved[place].subject))
    ) {
      return base;
    }
  }
  return null;
}

/**
 * What Approve on the page may record for a story pinned to a branch (`--head <branch>`) whose branch has moved since it
 * was told: null when the branch has not moved (approve the story's head as it is); the new tip and its base when the tip
 * is the story's commits rebased (the same patches, so the chapters still describe it); 'stale' when it moved any other way,
 * where an approval at the story's head would lapse at once against the tip and one at the tip would approve code the
 * story never told.
 */
export function approvableTip(meta: LocalMeta): { tip: string; base: string } | 'stale' | null {
  const tip = movedNow(meta)?.head_oid;
  if (!tip) {
    return null;
  }
  const approved = commitLog(gitDirOf(meta), [`${meta.base_oid}..${meta.head_oid}`]);
  const base = rebasedOnto({
    repo: gitDirOf(meta),
    tip,
    approved,
    told: meta.base,
    since: 0,
    patchesOnly: true,
  });
  return base ? { tip, base } : 'stale';
}

interface MoveApprovalOptions {
  stories: StoryStore;
  entry: LocalEntry;
  approval: Approval;
  tip: string;
  rebasedBase: string | null;
  run: string;
  now: number;
  via?: CarryVia;
}

/** Moves the story's approval to `tip` (`rebasedBase` is the tip's new base for a rebase), recording where it came from. */
function moveApproval({
  stories,
  entry,
  approval,
  tip,
  rebasedBase,
  run,
  now,
  via = rebasedBase ? 'rebase' : undefined,
}: MoveApprovalOptions): void {
  const id = entry.story.id;
  const dir = stories.dirOf(id);
  // the story follows its checkout, so its head moves to the commit now rather than on the next page poll
  const meta = dir ? refreshLocal(dir, readMeta(dir) as LocalMeta) : null;
  updateReviewRecord(stories, id, (record) => {
    record.approval = carriedApproval(approval, {
      tip,
      base: rebasedBase ?? meta?.base_oid ?? approval.base_oid,
      run,
      now,
      via,
    });
  });
}

const MAX_REBASED_COMMITS = 30;

/** The branch's tip is the approved commit and more: the approval moves to it only when the default branch was merged on top. */
function carryPlainMerge({
  stories,
  entry,
  approval,
  tip,
  now,
}: Pick<MoveApprovalOptions, 'stories' | 'entry' | 'approval' | 'tip' | 'now'>): boolean {
  if (!entry.repo_path || !isPlainMergeOn(entry.repo_path, approval.head_oid, tip)) {
    return false;
  }
  moveApproval({ stories, entry, approval, tip, rebasedBase: null, run: '', now, via: 'merge' });
  return true;
}

/** `plain` when `tip` is `approved` with only clean merges of the default branch on top (adapters' `mergeChainOf`); `unknown` when git cannot say. */
export function plainMergeVerdict(repo: string, approved: string, tip: string): MergeChain {
  try {
    const found = defaultBranchRefOf(repo);
    const bases = (found ? defaultBranchBases(found) : []).filter((ref) => commitOf(repo, ref));
    return bases.length ? mergeChainOf(repo, approved, tip, bases) : 'not';
  } catch {
    return 'unknown';
  }
}

export const isPlainMergeOn = (repo: string, approved: string, tip: string): boolean =>
  plainMergeVerdict(repo, approved, tip) === 'plain';

/**
 * An approved story's branch moved to `tip` with no fixer run: carries the approval when the tip is the approved commits
 * rebased with every patch unchanged (a reworded message is fine; a reordered, dropped, added or edited commit is not).
 * Returns whether it carried; any git trouble means no.
 */
export function carryRebasedApproval(
  stories: StoryStore,
  entry: LocalEntry,
  tip: string,
  now = Date.now(),
): boolean {
  try {
    const approval = readApproval(stories, entry.story.id);
    if (!entry.repo_path || !isRebaseCarriable(approval, now)) {
      return false;
    }
    if (tip === approval.head_oid) {
      return false;
    }
    if (isAncestor(entry.repo_path, approval.head_oid, tip)) {
      return carryPlainMerge({ stories, entry, approval, tip, now });
    }
    const approved = commitLog(entry.repo_path, [`${approval.base_oid}..${approval.head_oid}`]);
    if (!approved.length || approved.length > MAX_REBASED_COMMITS) {
      return false;
    }
    const told = toldBase(stories, entry.story.id);
    const base = rebasedOnto({
      repo: entry.repo_path,
      tip,
      approved,
      told,
      since: 0,
      patchesOnly: true,
      tipFallback: false,
    });
    if (!base) {
      return false;
    }
    moveApproval({ stories, entry, approval, tip, rebasedBase: base, run: '', now });
    return true;
  } catch {
    return false;
  }
}

/** The base ref the story was told against (a ref name or a sha), when its meta records one. */
function toldBase(stories: StoryStore, storyId: string): string | undefined {
  const dir = stories.dirOf(storyId);
  return dir ? (readMeta(dir) as LocalMeta | null)?.base : undefined;
}

interface ByHand {
  entry: LocalEntry & { repo_path: string; head_ref: string };
  approval: Approval & { base_oid: string };
  tip: string;
}

/** What `carryApprovalByHand` carries: the story's entry, its approval and the branch tip, or the reason it refuses. */
function byHandTarget(stories: StoryStore, storyId: string, target: string, now: number): ByHand {
  const entry = localEntries(stories, { now }).find((one) => one.story.id === storyId);
  if (!entry?.repo_path) {
    throw new Error(`no local story ${storyId} with a checkout (once-upon list shows them)`);
  }
  if (!entry.head_ref) {
    throw new Error(`${storyId} follows no branch, so there is no tip to carry to`);
  }
  const repo = entry.repo_path;
  const approval = readApproval(stories, storyId);
  if (!isCarriableByFixer(approval, now)) {
    throw new Error(`${storyId} has no approval to carry (none, undone, or past its window)`);
  }
  if (!approval.base_oid) {
    throw new Error(`${storyId}'s approval records no base, so its commits cannot be compared`);
  }
  const tip = commitOf(repo, entry.head_ref);
  if (!tip || tip !== commitOf(repo, target)) {
    throw new Error(`--to ${target} is not the tip of ${entry.head_ref}`);
  }
  if (tip === approval.head_oid) {
    throw new Error(`${storyId}'s approval is already at ${tip.slice(0, 9)}`);
  }
  if (isAncestor(repo, approval.head_oid, tip)) {
    throw new Error(
      'the tip adds commits on the approved ones: that is a fix to review, not a rebase',
    );
  }
  return {
    entry: { ...entry, repo_path: repo, head_ref: entry.head_ref },
    approval: { ...approval, base_oid: approval.base_oid },
    tip,
  };
}

/**
 * `once-upon approval carry --story ID --to SHA`: carries the story's approval (current or lapsed, fresh) to `target`, which must
 * be the tip of the branch the story follows, when the tip is the approved commits rebased onto a moved base: the same rule as a
 * fixer's rebase (patches, else the same subjects one for one when the base moved; a stacked branch counts the approved
 * count below the tip as its base) minus the run's timing, so a rebase done outside a fixer run carries. Never a fix on top.
 * Throws the reason it refused, changing nothing; returns where from and to, and whether the commits matched by patch.
 */
export function carryApprovalByHand(
  stories: StoryStore,
  storyId: string,
  target: string,
  now = Date.now(),
): { from: string; to: string; via: 'manual'; byPatch: boolean } {
  const { entry, approval, tip } = byHandTarget(stories, storyId, target, now);
  const repo = entry.repo_path;
  const approved = commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`]);
  const told = toldBase(stories, storyId);
  const base = rebasedOnto({
    repo,
    tip,
    approved,
    told,
    since: 0,
    ownRef: entry.head_ref,
    unmovedBase: approval.base_oid,
  });
  if (!base) {
    throw new Error(
      'the tip is not the approved commits rebased (same count and subjects one for one, onto a moved base; a base ' +
        `below them counts only on a branch other than ${entry.head_ref}, so a commit added under or over them is refused)`,
    );
  }
  const made = commitLog(repo, [`${base}..${tip}`]);
  const byPatch = made.every((one, place) => sameCommitChange(repo, approved[place].sha, one.sha));
  moveApproval({ stories, entry, approval, tip, rebasedBase: base, run: '', now, via: 'manual' });
  return { from: approval.head_oid, to: tip, via: 'manual', byPatch };
}

/** The card's newest local story on its branch (else the story the card holds, a branch renamed since it was told) and its stored approval; null for a card that is dropped or has no repo or branch. */
function approvedStoryOf(
  home: string,
  run: Pick<LedgerAgent, 'card' | 'repo' | 'branch'>,
  now: number,
) {
  // found by id among every stored card (an agent's, ADR-29, included); a run whose card nothing stores has the run's own repo and branch
  const found = new BacklogStore(home).items().find((one) => one.id === run.card);
  const item = found ?? { repo: run.repo, branch: run.branch, state: 'started', story: null };
  if (!item.branch || !item.repo || isDropped(item)) {
    return null;
  }
  const stories = new StoryStore({ home });
  const entries = localEntries(stories, { now });
  const entry =
    entries.find(
      (one) => one.story.branch === item.branch && sameRepo(one.story.repo, item.repo),
    ) ?? (item.story ? entries.find((one) => one.story.id === item.story) : undefined);
  return entry
    ? { stories, branch: item.branch, entry, approval: readApproval(stories, entry.story.id) }
    : null;
}

/** Whether the run amends the approved commits and keeps the approval: a failed deploy's fix, or a fix that resolves a conflict with another approved branch. */
const amendsApproved = (run: Pick<LedgerAgent, 'deployFix' | 'conflictFix'>): boolean =>
  run.deployFix === true || run.conflictFix === true;

/**
 * Deletes the approval of the card's newest local story when new work starts on it (an author's build or a fixer without
 * `--rebase`, `--deploy-fix` or `--conflict-fix`); returns the line to print, or null when nothing was cleared. A plan
 * author and every other role never touch it. With `reported` (a fix recorded after the fact), an approval that already
 * names that commit or the branch tip stays: it was given for this very work.
 */
export function clearForNewWork(
  home: string,
  start: {
    card: string;
    role: string | null;
    plan?: boolean;
    keeps?: boolean;
    reported?: string;
    repo?: string | null;
    branch?: string | null;
  },
  now = Date.now(),
): string | null {
  const isNewWork =
    (start.role === 'author' && !start.plan) || (start.role === 'fixer' && !start.keeps);
  const found = isNewWork ? approvedStoryOf(home, start, now) : null;
  if (!found?.approval || namesReported(found, start.reported)) {
    return null;
  }
  if (!clearApproval(found.stories, found.entry.story.id)) {
    return null;
  }
  return `approval cleared: new work starts on ${found.entry.story.id} (approved ${found.approval.head_oid.slice(0, 7)})`;
}

/** Whether the approval already names the reported commit or the tip of the story's branch. */
function namesReported(
  found: NonNullable<ReturnType<typeof approvedStoryOf>>,
  reported: string | undefined,
): boolean {
  const { entry, approval } = found;
  if (!reported || !approval || !entry.repo_path) {
    return false;
  }
  const names = [commitOf(entry.repo_path, reported) ?? reported];
  if (entry.head_ref) {
    names.push(commitOf(entry.repo_path, entry.head_ref) ?? '');
  }
  return names.includes(approval.head_oid);
}

/** Whether the run began with the branch at the approved commit or past it (an unknown start counts): a rebase the run made itself starts there. */
const startedOnApproved = (repo: string, run: LedgerAgent, approved: string): boolean =>
  !run.tip || isAncestor(repo, approved, run.tip);

/** What a carry reports: where the approval went from and to, `via: 'rebase'` for a rebase, and the delta of a conflict fix or a rebase whose patches changed. */
export interface Carried {
  from: string;
  to: string;
  via?: 'rebase';
  delta?: Delta;
}

type Carry = { carried: Carried } | { why: string } | null;

/**
 * Whether an amending run began at the approved commit, or at a rebase of it with the same patches: earlier work nobody
 * approved is not the run's to carry. An unknown start (or an approval with no base) is let through.
 */
function startedFromApproved(
  repo: string,
  run: LedgerAgent,
  approval: Approval,
  told: string | undefined,
): boolean {
  if (!run.tip || run.tip === approval.head_oid || !approval.base_oid) {
    return true;
  }
  const approved = commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`]);
  return !!rebasedOnto({ repo, tip: run.tip, approved, told, since: 0, patchesOnly: true });
}

/** The change an approval was given for, and the change at `tip` over `base`: what a carry compares. */
function deltaOf(
  repo: string,
  approval: Approval,
  now: { base: string | null; tip: string },
): Delta {
  const was = { base: approval.base_oid ?? approval.head_oid, head: approval.head_oid };
  return changeDelta(repo, was, { base: now.base ?? was.base, head: now.tip });
}

/** The carry of a finished fixer run, or why a run that asked to keep the approval did not carry it (null: nothing to say). */
function tryCarry(home: string, run: LedgerAgent, now: number): Carry {
  const commit = run.result?.commit;
  if (run.role !== 'fixer' || run.state !== 'done' || !run.card || !commit) {
    return null;
  }
  const found = approvedStoryOf(home, run, now);
  if (!found) {
    return null;
  }
  const { stories, branch, entry, approval } = found;
  if (!entry.repo_path || !entry.head_ref || !isCarriableByFixer(approval, now)) {
    return null;
  }
  const repo = entry.repo_path;
  const tip = commitOf(repo, entry.head_ref);
  if (!tip || tip !== commitOf(repo, commit) || tip === approval.head_oid) {
    return null;
  }
  const refuse = (why: string): Carry => (keepsApproval(run) ? { why } : null);
  const told = toldBase(stories, entry.story.id);
  if (amendsApproved(run) && !startedFromApproved(repo, run, approval, told)) {
    return refuse(
      `the run started at ${shortSha(run.tip ?? '')}, not at the approved ${shortSha(approval.head_oid)}: earlier work nobody approved came first`,
    );
  }
  // only what the fixer's run committed: the approved commit is behind the tip, and nothing between was made before the run
  const since = Math.floor((run.started?.getTime() ?? Infinity) / 1000) * 1000;
  let rebasedBase: string | null = null;
  if (isAncestor(repo, approval.head_oid, tip)) {
    if (!amendsApproved(run)) {
      return refuse('the tip adds commits on the approved ones: that is new work, not a rebase');
    }
    if (isApprovalPushed(repo, branch, approval.head_oid)) {
      return refuse('the approved commit is already pushed, so a commit after it is a later round');
    }
    const made = commitLog(repo, [`${approval.head_oid}..${tip}`]);
    if (!made.length || made.some((one) => !(Date.parse(one.at) >= since))) {
      return refuse(
        'commits older than the run lie between the approved commit and the tip (a merge brings in the other branch’s history): rebase onto the other branch, do not merge it',
      );
    }
  } else {
    // or the tip is the approved commits rebased (onto a moved main, a conflict resolved or not)
    const approved = approval.base_oid
      ? commitLog(repo, [`${approval.base_oid}..${approval.head_oid}`])
      : [];
    rebasedBase = rebasedOnto({
      repo,
      tip,
      approved,
      told,
      since,
      // a deploy fix or conflict fix keeps the approval through an amend that changed the code, and a `--rebase` through a resolved conflict: the subjects are enough for those
      unmovedBase: amendsApproved(run) ? null : approval.base_oid,
      // a run with no keep flag, or one whose base moved before it started (a hand rebase that lapsed the approval), carries the same patches only
      patchesOnly: !(
        amendsApproved(run) ||
        (run.rebase && startedOnApproved(repo, run, approval.head_oid))
      ),
    });
    if (!rebasedBase) {
      return refuse(
        'the tip is not the approved commits rebased (same count, same patches or subjects)',
      );
    }
  }
  moveApproval({ stories, entry, approval, tip, rebasedBase, run: run.run ?? '', now });
  const changed =
    run.conflictFix ||
    (run.rebase && !!rebasedBase && !samePatches(repo, approval, rebasedBase, tip));
  return {
    carried: {
      from: approval.head_oid,
      to: tip,
      ...(rebasedBase && { via: 'rebase' as const }),
      ...(changed && { delta: deltaOf(repo, approval, { base: rebasedBase, tip }) }),
    },
  };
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

/** The commit a card's story was first approved for (through any carries): the sha a critic of a kept-approval fix checks the delta from. */
export function approvedCommitOf(home: string, card: string, now = Date.now()): string | null {
  const approval = approvedStoryOf(home, { card, repo: null, branch: null }, now)?.approval;
  return approval ? carriedFrom(approval) : null;
}

/**
 * The card id a finished fixer run owes a retell on: its card has a local story that is not approved (a carried approval counts)
 * and the branch tip has moved past the commit the story was told over, by the board's own rule (`branchMovedPastAsync`, which
 * a pure rebase does not trip). The story is the newest on the card's branch, else the one the card holds. Null for any other
 * run, a landed or dropped card, a story with no told commit, or a story in step.
 */
export async function retellOwed(
  home: string,
  run: LedgerAgent,
  now = Date.now(),
): Promise<string | null> {
  if (run.role !== 'fixer' || run.state !== 'done' || !run.card) {
    return null;
  }
  const item = new BacklogStore(home).items().find((one) => one.id === run.card) ?? {
    repo: run.repo,
    branch: run.branch,
    state: 'started',
    story: null,
  };
  if (!item.branch || !item.repo || isDropped(item)) {
    return null;
  }
  const entries = localEntries(new StoryStore({ home }), { now });
  const entry =
    (item.story ? entries.find((one) => one.story.id === item.story) : undefined) ??
    entries.find((one) => one.story.branch === item.branch && sameRepo(one.story.repo, item.repo));
  if (!entry?.repo_path || !entry.head_ref || !entry.told_head_oid || entry.approval) {
    return null;
  }
  const tip = commitOf(entry.repo_path, entry.head_ref);
  if (!tip) {
    return null;
  }
  const found = defaultBranchRefOf(entry.repo_path);
  const bases = found ? defaultBranchBases(found) : [];
  const moved = await branchMovedPastAsync(entry.repo_path, entry.told_head_oid, tip, bases);
  return moved ? run.card : null;
}
