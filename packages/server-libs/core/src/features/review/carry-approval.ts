/**
 * A fixer's commit, or its rebase, carries the approval. Approving a local story names the head it approved, and a new
 * commit or a rebase changes that, so a fixer run's commit (a fix round after the approval) or its rebase onto a moved
 * main would send the card back to Ready for your review. When a fixer's run on the card finishes `--commit` at the tip of
 * the story's branch, the approval moves to that commit, with `carried` recording where it came from (`via: 'rebase'`
 * when it was a rebase). The approval is the one you gave: `at` stays, so APPROVED_DAYS counts from it.
 *
 * It carries only when all hold: the run's role is `fixer` (the start row keeps it; an older run has none and never
 * carries), it is done, it names a card with a branch and repo, that card's newest local story has an approval
 * (current, or `lapsed` because the background check saw the new tip first) under APPROVED_DAYS, and the commit is the
 * tip of the ref the story follows and not the commit approved, and one of these:
 * - a fix: the approved commit is behind the tip and every commit between them was made since the run started (a commit
 *   by someone else is not the fixer's to carry);
 * - a rebase: the approved commit is not behind the tip, and the commits from the tip's new base (its merge-base with the
 *   story's base ref: the `base` the story was told over when that is a branch or ref, else origin's default branch or
 *   main/master) to the tip, all made since the run started, are the approved commits (those between the approval's
 *   `base_oid` and its `head_oid`) one for one, in order: the same change for each (stories/src/same-change.ts, the follow's and
 *   landing's rule too: a lockfile both commits modify is not compared), or, when a conflict
 *   was resolved and a patch-id differs, the same number of commits with the same subjects, but only when the base moved
 *   (the new base is not the approval's `base_oid`) in the run's own rebase (it started at the approved commit or past it): an amend in place on the same base that changes the code carries nothing, except for a `deploy_fix` run, which a failed deploy's fix amends and keeps its approval. A rebase that drops, adds or
 *   rewords a commit carries nothing. A branch stacked on another unlanded branch has its own commits at the top of the
 *   tip, whatever lies under them: the approved count of commits below the tip counts as the new base too.
 * A fix carries only while the approval is unspent: once the approved commit is on origin (`origin/<branch>`, the push of
 * that round), a commit after it is a later round of the card (state/queues/backlog/round.ts) and is approved on its own, so
 * nothing carries. The rules (what counts, lapsed, carried, pushed) are stories/src/story-state.ts; this file moves the approval. A rebase still
 * carries after a push: the approved commits are the same, on a new base.
 * An undone approval is gone, so there is nothing to carry. A story pinned to the commits it was told over
 * (`--head <branch>`) keeps its head, so `carried.from` is the first approved commit: `approvalOf` counts the approval
 * for the story at that head too. A rebase done outside a fixer run is carried by hand (`carryApprovalByHand`, `via: 'manual'`).
 */
import {
  commitLog,
  branchMovedPastAsync,
  branchesContaining,
  commitOf,
  defaultBranchBases,
  defaultBranchRefOf,
  isAncestor,
  mergeBase,
  patchId,
  revParse,
} from '@once-upon-a-diff/adapters/git';
import { sameCommitChange } from '@once-upon-a-diff/stories/same-change';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { movedNow, refreshLocal } from '@once-upon-a-diff/stories/local-diff';
import {
  carriedApproval,
  isApprovalPushed,
  isCarriableByFixer,
  isRebaseCarriable,
  readApproval,
  type Approval,
} from '@once-upon-a-diff/stories/story-state';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import type { LocalCommit } from '@once-upon-a-diff/contracts/types';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { localEntries, type LocalEntry } from './story-lists.ts';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { updateReviewRecord } from './review-record.ts';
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
  via?: 'rebase' | 'manual';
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
    if (tip === approval.head_oid || isAncestor(entry.repo_path, approval.head_oid, tip)) {
      return false;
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

/** Whether the run began with the branch at the approved commit or past it (an unknown start counts): a rebase the run made itself starts there. */
const startedOnApproved = (repo: string, run: LedgerAgent, approved: string): boolean =>
  !run.tip || run.deployFix === true || isAncestor(repo, approved, run.tip);

/** Carries the approval of the finished fixer run's story to its commit; returns where from and to, and `via: 'rebase'` for a rebase, or null when nothing carried. */
export function carryApproval(
  home: string,
  run: LedgerAgent,
  now = Date.now(),
): { from: string; to: string; via?: 'rebase' } | null {
  const commit = run.result?.commit;
  if (run.role !== 'fixer' || run.state !== 'done' || !run.card || !commit) {
    return null;
  }
  // found by id among every stored card (an agent's, ADR-29, included); a run whose card nothing stores has the run's own repo and branch
  const found = new BacklogStore(home).items().find((one) => one.id === run.card);
  const item = found ?? { repo: run.repo, branch: run.branch, state: 'started', story: null };
  if (!item.branch || !item.repo || isDropped(item)) {
    return null;
  }
  const stories = new StoryStore({ home });
  // the newest local story on the card's branch, else the story the card holds (a branch renamed or edited since it was told)
  const entries = localEntries(stories, { now });
  const entry =
    entries.find(
      (one) => one.story.branch === item.branch && sameRepo(one.story.repo, item.repo),
    ) ?? (item.story ? entries.find((one) => one.story.id === item.story) : undefined);
  const approval = entry && readApproval(stories, entry.story.id);
  if (!entry?.repo_path || !entry.head_ref || !isCarriableByFixer(approval, now)) {
    return null;
  }
  const tip = commitOf(entry.repo_path, entry.head_ref);
  if (!tip || tip !== commitOf(entry.repo_path, commit) || tip === approval.head_oid) {
    return null;
  }
  // only what the fixer's run committed: the approved commit is behind the tip, and nothing between was made before the run
  const since = Math.floor((run.started?.getTime() ?? Infinity) / 1000) * 1000;
  let rebasedBase: string | null = null;
  if (isAncestor(entry.repo_path, approval.head_oid, tip)) {
    if (isApprovalPushed(entry.repo_path, item.branch, approval.head_oid)) {
      return null;
    }
    const made = commitLog(entry.repo_path, [`${approval.head_oid}..${tip}`]);
    if (!made.length || made.some((one) => !(Date.parse(one.at) >= since))) {
      return null;
    }
  } else {
    // or the tip is the approved commits rebased (onto a moved main, a conflict resolved or not)
    const told = toldBase(stories, entry.story.id);
    const approved = approval.base_oid
      ? commitLog(entry.repo_path, [`${approval.base_oid}..${approval.head_oid}`])
      : [];
    rebasedBase = rebasedOnto({
      repo: entry.repo_path,
      tip,
      approved,
      told,
      since,
      // a deploy fix keeps the approval through an amend that changed the code: the subjects are enough for it
      unmovedBase: run.deployFix ? null : approval.base_oid,
      // the base moved before the run (a hand rebase that lapsed the approval) is not the fixer's rebase: same patches only
      patchesOnly: !startedOnApproved(entry.repo_path, run, approval.head_oid),
    });
    if (!rebasedBase) {
      return null;
    }
  }
  moveApproval({ stories, entry, approval, tip, rebasedBase, run: run.run ?? '', now });
  return { from: approval.head_oid, to: tip, ...(rebasedBase && { via: 'rebase' as const }) };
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
