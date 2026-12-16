/**
 * The one rule for "is this the same change": carry (an approval follows a rebased commit), follow (a PR carries what a
 * story was told over) and landing (a deploy holds a card's commit) all ask it here, and `same-change-guard.test.ts` fails
 * a second one. Two ranges are the same change when their heads are one commit, or when every file's change is alike: the
 * +/- lines (diff.ts `contentHash`, with the file's path, kind and rename) and where each sits by name (the `@@` header, the
 * function git says the hunk is in), but not the commit ids or the line numbers a rebase moves. A lockfile is the one thing
 * let go: a modified lockfile on both sides is not compared, because a rebase regenerates it (what it resolves is not
 * looked at, and so two commits that only modify a lockfile are the same, for carry; landing, which closes a card, asks for no
 * fingerprint of such a commit, so it matches only by sha or pick); a lockfile added or removed on one side, and every other file, must match. A range that changes nothing, a
 * merge commit and a commit git cannot read are never the same as another (only as themselves).
 */
import { commitOf, diffText, runGit } from '@once-upon-a-diff/adapters/git';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { contentHash, parseUnifiedDiff } from './diff.ts';
import { LOCKFILES } from './hunk-coverage.ts';

/** The commits a diff is between (base is the merge-base). */
export interface Range {
  base: string;
  head: string;
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** The `@@` header each changed line sits under, in order: what a rebase keeps and a change that moved to another function does not. */
const placesOf = (file: DiffFile): string[] =>
  file.hunks.flatMap((hunk) =>
    hunk.lines.filter((line) => /^[+-]/.test(line)).map(() => hunk.header),
  );

const isModifiedLockfile = (file: DiffFile): boolean =>
  file.kind === 'modified' && LOCKFILES.test(file.rel);

/** What `changeFingerprint` can be asked: `lockOnlyIsSame: false` gives no fingerprint to a range that only modifies lockfiles. */
export interface FingerprintOptions {
  lockOnlyIsSame?: boolean;
}

const fileKey = (file: DiffFile): string =>
  isModifiedLockfile(file)
    ? `${file.rel}|regenerated`
    : `${file.rel}|${contentHash(file)}|${placesOf(file).join('\n')}`;

const fingerprintOf = (files: DiffFile[], lockOnlyIsSame: boolean): string | null => {
  const lockOnly = files.length > 0 && files.every(isModifiedLockfile);
  return files.length && (lockOnlyIsSame || !lockOnly)
    ? files.map(fileKey).sort().join('\n')
    : null;
};

/** Fingerprints already computed, by repo, base and head (a commit never changes). Failures are not kept. */
const prints = new Map<string, string | null>();

/** What a range changes, as a string equal for two ranges exactly when they are the same change; null when it changes nothing or git cannot read it. */
export function changeFingerprint(
  repo: string,
  range: Range,
  { lockOnlyIsSame = true }: FingerprintOptions = {},
): string | null {
  const key = `${repo}\0${range.base}\0${range.head}\0${lockOnlyIsSame}`;
  if (prints.has(key)) {
    return prints.get(key) ?? null;
  }
  let print: string | null = null;
  try {
    const files = [...parseUnifiedDiff(diffText(repo, range.base, range.head)).values()];
    print = fingerprintOf(files, lockOnlyIsSame);
  } catch {
    return null;
  }
  if (prints.size >= 1000) {
    prints.clear();
  }
  prints.set(key, print);
  return print;
}

/** The range a commit makes (its parent to it; a root commit's is from the empty tree); null for a merge or an unreadable commit. */
export function commitRange(repo: string, sha: string): Range | null {
  try {
    const [head, ...parents] = runGit(repo, ['rev-list', '--parents', '-n', '1', sha], {
      quiet: true,
    })
      .trim()
      .split(/\s+/);
    return parents.length > 1 || !head ? null : { base: parents[0] ?? EMPTY_TREE, head };
  } catch {
    return null;
  }
}

/** Whether two ranges are the same change (see the file's header). */
export function sameChange(repo: string, one: Range, other: Range): boolean {
  if (one.head === other.head) {
    return true;
  }
  const [was, now] = [changeFingerprint(repo, one), changeFingerprint(repo, other)];
  return was !== null && was === now;
}

/** Whether two commits make the same change; a merge is only the same as itself. */
export function sameCommitChange(repo: string, one: string, other: string): boolean {
  const [was, now] = [commitRange(repo, one), commitRange(repo, other)];
  if (was && now) {
    return sameChange(repo, was, now);
  }
  const same = commitOf(repo, one);
  return !!same && same === commitOf(repo, other);
}
