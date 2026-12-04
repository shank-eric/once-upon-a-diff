/**
 * Does a branch's PR carry what a local story was told over? Compared by what each file's change says (diff.ts
 * `contentHash`: the +/- lines, not the commit ids or where the hunks sit) and by where in the file each change sits by name
 * (the `@@` header, the function git says the hunk is in), so a branch rebased onto a moved base, with new commit ids, still
 * matches, but the same line landing in another function after a conflict resolved otherwise does not. The line numbers are
 * left out on purpose: every rebase moves them (`remapRefs` shifts a story's refs by them instead). A lockfile is the one thing let go: a rebase regenerates it, so a lockfile that is a modified
 * file on both sides (the told range and the PR) is not compared. A lockfile added or removed on one side, and every other
 * file, package.json included, must match exactly. What this accepts: the lockfile's contents may differ (what it resolves
 * is not looked at). The follow (orchestration/bridge/follow-pr.ts) carries no Viewed marks over, so on the PR's page the
 * lockfile still reads as unviewed: that is the safeguard.
 */
import { commitOf, diffText } from '@once-upon-a-diff/adapters/git';
import { LOCKFILES } from '@once-upon-a-diff/stories/hunk-coverage';
import { contentHash, parseUnifiedDiff } from '@once-upon-a-diff/stories/diff';
import type { Plan, PlanRef } from '@once-upon-a-diff/stories/chapters';
import type { LocalEntry } from './story-lists.ts';
import type { BranchPr } from './github-checks.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';

/** The commits a diff is between (base is the merge-base). */
export interface Range {
  base: string;
  head: string;
}

/**
 * `same`: the PR's head is the story's head. `rebased`: other commits, the same change in every file (a modified lockfile
 * on both sides aside). `differs`: the PR changes something the story was not told over. null: git can't read a commit
 * (not fetched yet), so nothing can be said.
 */
export type PrMatch = 'same' | 'rebased' | 'differs' | null;

const filesOf = (repo: string, range: Range): Map<string, DiffFile> =>
  parseUnifiedDiff(diffText(repo, range.base, range.head));

/** A lockfile both ranges modify: the one change a rebase regenerates, so it is not held against the PR. */
export const isRegenerated = (told: DiffFile | undefined, pr: DiffFile | undefined): boolean =>
  !!told && !!pr && told.kind === 'modified' && pr.kind === 'modified' && LOCKFILES.test(told.rel);

/** The `@@` header each changed line sits under, in order: what a rebase keeps and a change that moved to another function does not. */
const placesOf = (file: DiffFile): string[] =>
  file.hunks.flatMap((hunk) =>
    hunk.lines.filter((line) => /^[+-]/.test(line)).map(() => hunk.header),
  );

const samePlaces = (told: DiffFile, pr: DiffFile): boolean =>
  placesOf(told).join('\n') === placesOf(pr).join('\n');

/** Whether the PR's change to a file is the one the story was told over (told or pr is undefined for a file only one side touches). */
const sameChange = (told: DiffFile | undefined, pr: DiffFile | undefined): boolean =>
  (!!told && !!pr && contentHash(told) === contentHash(pr) && samePlaces(told, pr)) ||
  isRegenerated(told, pr);

/** How a branch's PR (its merge-base with the story's base, and head) relates to the range the story was told over. */
export function prMatchOf(repo: string, told: Range, pr: Range): PrMatch {
  if (told.head === pr.head) {
    return 'same';
  }
  if (![told.base, told.head, pr.base, pr.head].every((oid) => commitOf(repo, oid))) {
    return null;
  }
  const [before, after] = [filesOf(repo, told), filesOf(repo, pr)];
  const rels = new Set([...before.keys(), ...after.keys()]);
  return [...rels].every((rel) => sameChange(before.get(rel), after.get(rel)))
    ? 'rebased'
    : 'differs';
}

/** One changed line of a file's diff: its text and where it stands on each side (the line it is or would be). */
interface Changed {
  text: string;
  oldLine: number;
  newLine: number;
}

function changedLines(file: DiffFile): Changed[] {
  const out: Changed[] = [];
  for (const hunk of file.hunks) {
    let [oldLine, newLine] = [hunk.oldStart, hunk.newStart];
    for (const line of hunk.lines) {
      if (line[0] === '\\') {
        continue; // "No newline at end of file": on neither side
      }
      if (line[0] === '+' || line[0] === '-') {
        out.push({ text: line, oldLine, newLine });
      }
      oldLine += line[0] === '+' ? 0 : 1;
      newLine += line[0] === '-' ? 0 : 1;
    }
  }
  return out;
}

type Shift = (side: 'L' | 'R', line: number) => number;

/**
 * How far a line of the story's diff moved in the PR's: the shift of the changed line nearest to it (the earlier on a tie).
 * Null when the two files do not change the same lines.
 */
function shifter(told: DiffFile, pr: DiffFile): Shift | null {
  const [before, after] = [changedLines(told), changedLines(pr)];
  const same =
    before.length === after.length &&
    before.every((change, index) => change.text === after[index].text);
  if (!same || !before.length) {
    return null;
  }
  return (side, line) => {
    const key = side === 'L' ? 'oldLine' : 'newLine';
    let nearest = 0;
    before.forEach((change, index) => {
      if (Math.abs(change[key] - line) < Math.abs(before[nearest][key] - line)) {
        nearest = index;
      }
    });
    return after[nearest][key] - before[nearest][key];
  };
}

/** Moves a ref that names lines by `shift`; a ref with no lines (a whole file) stays. */
function shiftRef(ref: PlanRef, shift: Shift): void {
  if (ref.start === undefined || ref.start === null || ref.start === '') {
    return;
  }
  const side = ref.side === 'L' ? 'L' : 'R';
  const [start, end] = [+ref.start, +(ref.end || ref.start)];
  [ref.start, ref.end] = [start + shift(side, start), end + shift(side, end)];
}

/**
 * Moves a story's refs from the lines of the range it was told over to the same lines of the PR's range (a rebase moves
 * hunks, and a ref left where it was would highlight other code, or leave a moved hunk uncovered). Each ref line shifts as
 * the nearest changed line did. A file the two ranges do not change alike (a regenerated lockfile) keeps its refs, and the
 * publish gate says whether they still hold. Changes `plan` in place.
 */
export function remapRefs(repo: string, told: Range, pr: Range, plan: Plan): void {
  const [before, after] = [filesOf(repo, told), filesOf(repo, pr)];
  const shifts = new Map<string, Shift | null>();
  const shiftFor = (rel: string): Shift | null => {
    const [was, now] = [before.get(rel), after.get(rel)];
    if (!shifts.has(rel)) {
      shifts.set(rel, was && now ? shifter(was, now) : null);
    }
    return shifts.get(rel) ?? null;
  };
  for (const ref of (plan.chapters ?? []).flatMap((chapter) => chapter.refs ?? [])) {
    const shift = shiftFor(String(ref.path));
    if (shift) {
      shiftRef(ref, shift);
    }
  }
}

/**
 * What a follow reports to the watcher: `followed` (the PR has the story), `settled` (nothing left to follow: the PR has a
 * story of its own, or the story was marked by hand), `retry` (not now: the next pass tries again, and the story is not
 * retired meanwhile).
 */
export type FollowOutcome = 'followed' | 'settled' | 'retry';

/** What a follow is kept by: the PR it is for (`repo#number`), and the story's follow of it (`id@number`). */
export const followKeys = ({ story }: LocalEntry, { number }: BranchPr) => ({
  pr: `${story.repo}#${number}`,
  settled: `${story.id}@${number}`,
});
