// Line numbers are left out on purpose: every rebase moves them (`remapRefs` shifts the refs instead).
// A lockfile modified on both sides is not compared (a rebase regenerates it); no Viewed marks carry over.
import { commitOf, diffText } from '@once-upon-a-diff/adapters/git';
import { parseUnifiedDiff } from '@once-upon-a-diff/stories/diff';
import { sameChange, type Range } from '@once-upon-a-diff/stories/same-change';
import type { Plan, PlanRef } from '@once-upon-a-diff/stories/chapters';
import type { LocalEntry } from './story-lists.ts';
import type { BranchPr } from './github-checks.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';

/** null: git can't read a commit (not fetched yet), so nothing can be said. */
export type PrMatch = 'same' | 'rebased' | 'differs' | null;

export type { Range };

const filesOf = (repo: string, range: Range): Map<string, DiffFile> =>
  parseUnifiedDiff(diffText(repo, range.base, range.head));

/** How a branch's PR (its merge-base with the story's base, and head) relates to the range the story was told over. */
export function prMatchOf(repo: string, told: Range, pr: Range): PrMatch {
  if (told.head === pr.head) {
    return 'same';
  }
  if (![told.base, told.head, pr.base, pr.head].every((oid) => commitOf(repo, oid))) {
    return null;
  }
  return sameChange(repo, told, pr) ? 'rebased' : 'differs';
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

/** The shift of the changed line nearest to it (the earlier on a tie); null when the two files do not change the same lines. */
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

/** A file the two ranges do not change alike (a regenerated lockfile) keeps its refs; changes `plan` in place. */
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

/** `retry`: the next pass tries again and the story is not retired meanwhile. */
export type FollowOutcome = 'followed' | 'settled' | 'retry';

/** What a follow is kept by: the PR it is for (`repo#number`), and the story's follow of it (`id@number`). */
export const followKeys = ({ story }: LocalEntry, { number }: BranchPr) => ({
  pr: `${story.repo}#${number}`,
  settled: `${story.id}@${number}`,
});
