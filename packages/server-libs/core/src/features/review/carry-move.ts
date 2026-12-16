import {
  commitLog,
  commitOf,
  defaultBranchBases,
  defaultBranchRefOf,
  isAncestor,
  mergeChainOf,
  type MergeChain,
} from '@once-upon-a-diff/adapters/git';
import { sameCommitChange } from '@once-upon-a-diff/stories/same-change';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { refreshLocal } from '@once-upon-a-diff/stories/local-diff';
import {
  carriedApproval,
  isCarriableByFixer,
  isRebaseCarriable,
} from '@once-upon-a-diff/stories/story-carried';
import { readApproval, type Approval } from '@once-upon-a-diff/stories/story-state';
import type { CarryVia } from '@once-upon-a-diff/stories/review-record';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import { localEntries, type LocalEntry } from './story-lists.ts';
import { updateReviewRecord } from './review-record.ts';
import { rebasedOnto } from './carry-rebase.ts';

export interface MoveApprovalOptions {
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
export function moveApproval({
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
export function toldBase(stories: StoryStore, storyId: string): string | undefined {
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
