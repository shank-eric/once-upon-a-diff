import {
  commitLog,
  branchesContaining,
  defaultBranchBases,
  defaultBranchRefOf,
  isAncestor,
  mergeBase,
  patchId,
  revParse,
} from '@once-upon-a-diff/adapters/git';
import { sameCommitChange } from '@once-upon-a-diff/stories/same-change';
import { movedNow } from '@once-upon-a-diff/stories/local/diff';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import type { LocalCommit } from '@once-upon-a-diff/contracts/types';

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

/** With no `ownRef` any base counts; else it must be on the story's told ref or on a local branch other than `ownRef`. */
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

/** `patchesOnly` refuses a conflicted rebase's same-subjects match; no `tipFallback` so a commit added below the approved ones isn't carried. */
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
  const bases = candidateBases(repo, tip, { approved, told, tipFallback, ownRef });
  for (const base of bases) {
    const made = commitLog(repo, [`${base}..${tip}`]);
    if (!madeSince(made, approved.length, since)) {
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

const madeSince = (made: LocalCommit[], count: number, since: number): boolean =>
  made.length > 0 && made.length === count && made.every((one) => Date.parse(one.at) >= since);

function mergeBases(repo: string, tip: string, told: string | undefined): string[] {
  const bases: string[] = [];
  for (const ref of new Set(baseRefs(repo, told))) {
    try {
      bases.push(mergeBase(repo, ref, tip));
    } catch {
      // the ref is not here
    }
  }
  return bases;
}

function belowTip(
  repo: string,
  tip: string,
  { approved, told, ownRef }: Pick<RebasedOntoOptions, 'approved' | 'told' | 'ownRef'>,
): string[] {
  try {
    const below = revParse(repo, `${tip}~${approved.length}`);
    return isParentBase(repo, below, told, ownRef) ? [below] : [];
  } catch {
    // fewer commits than were approved
    return [];
  }
}

// the story's base ref and main/master first; then wherever the branch's own commits sit, so a branch stacked on
// another unlanded branch (its merge-base with main is that branch's commits further down) carries too
function candidateBases(
  repo: string,
  tip: string,
  options: Pick<RebasedOntoOptions, 'approved' | 'told' | 'tipFallback' | 'ownRef'>,
): Set<string> {
  const bases = mergeBases(repo, tip, options.told);
  if (options.approved.length && options.tipFallback) {
    bases.push(...belowTip(repo, tip, options));
  }
  return new Set(bases);
}

/** null: not moved; a tip and base: rebased, same patches; 'stale': moved otherwise (the head would lapse, the tip is untold code). */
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
