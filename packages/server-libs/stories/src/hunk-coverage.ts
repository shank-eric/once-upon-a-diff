import type {
  Chapter,
  DiffFile,
  DiffHunk,
  LineSpan,
  UncoveredFile,
} from '@once-upon-a-diff/contracts/types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import { formatLineRef, toSide } from '@once-upon-a-diff/terms/line-refs';
import { pointersOf } from './pointer-ranges.ts';
import type { CoverageOptions } from './pointer-ranges.ts';

export { SMALL_FILE_LINES, LOCKFILES, countedRefs } from './pointer-ranges.ts';
export type { CoverageOptions };

/** A file an entry marks `"whole"` past this many changed lines is told thinly: one chapter says all of it. */
export const WHOLE_WARN_LINES = 300;
/** A hunk this long (on the side its ref names) that the chapter's pointers barely touch is told thinly. */
export const BIG_HUNK_LINES = 60;
/** The least a big hunk's pointers should cover, as a share of its lines. */
const THIN_SHARE = 0.1;
/** A hunk's lines on each side, context included: {L: {start, end}, R: {start, end}}. An empty side is its one anchor line. */
export function sidesOf(
  hunk: Pick<DiffHunk, 'oldStart' | 'oldLines' | 'newStart' | 'newLines'>,
): Record<Side, { start: number; end: number }> {
  const span = (start: number, count: number) => ({ start, end: start + Math.max(count, 1) - 1 });
  return { L: span(hunk.oldStart, hunk.oldLines), R: span(hunk.newStart, hunk.newLines) };
}

const overlaps = (range: { start: number; end: number }, side: { start: number; end: number }) =>
  range.start <= side.end && range.end >= side.start;

/** A hunk as a line reference the narrative could use: `path:40-58`, or `path:L12-20` for one that only removes lines. */
function hunkRef(rel: string, hunk: DiffHunk): string {
  const removesOnly = hunk.lines.every((line) => !line.startsWith('+'));
  const side = removesOnly ? 'L' : 'R';
  const { start, end } = sidesOf(hunk)[side];
  return formatLineRef(rel, { side, start, end });
}

export function uncoveredHunks(
  chapters: Chapter[],
  diff: Map<string, DiffFile>,
  options: CoverageOptions = {},
): UncoveredFile[] {
  const { listed, whole, ranges } = pointersOf(chapters, diff, options);
  const out: UncoveredFile[] = [];
  for (const file of diff.values()) {
    if (!listed.has(file.rel) || whole.has(file.rel) || file.binary || !file.hunks.length) {
      continue;
    }
    const pointed = ranges.get(file.rel)!; // every file of the diff has its list
    const missed = file.hunks.filter((hunk) => {
      const sides = sidesOf(hunk);
      return !pointed.some((range) => overlaps(range, sides[toSide(range.side)]));
    });
    if (missed.length) {
      out.push({
        rel: file.rel,
        hunks: missed.map((hunk) => {
          const ref = hunkRef(file.rel, hunk);
          const side: Side = /:L\d/.test(ref) ? 'L' : 'R';
          return { side, ...sidesOf(hunk)[side], ref };
        }),
      });
    }
  }
  return out;
}

/** A place the story tells thinly: a whole file past WHOLE_WARN_LINES, or a big hunk its pointers barely touch. */
export interface ThinPlace {
  rel: string;
  /** `path` for a whole file, else the hunk's line reference */
  ref: string;
  kind: 'whole' | 'hunk';
  /** changed lines of the file (whole), or lines of the hunk */
  lines: number;
  /** lines of a hunk the pointers cover */
  covered?: number;
}

export function thinHunks(
  chapters: Chapter[],
  diff: Map<string, DiffFile>,
  options: CoverageOptions = {},
): ThinPlace[] {
  const { listed, whole, marked, ranges } = pointersOf(chapters, diff, options);
  const out: ThinPlace[] = [];
  for (const file of diff.values()) {
    if (!listed.has(file.rel) || file.binary) {
      continue;
    }
    if (marked.has(file.rel)) {
      const place = thinWholeFile(file);
      if (place) {
        out.push(place);
      }
    } else if (!whole.has(file.rel)) {
      out.push(...thinHunksOf(file, ranges.get(file.rel)!));
    }
  }
  return out;
}

const thinHunksOf = (file: DiffFile, fileRanges: LineSpan[]): ThinPlace[] =>
  file.hunks.flatMap((hunk) => thinHunkOf(file.rel, hunk, fileRanges) ?? []);

/** A file marked whole that is more than WHOLE_WARN_LINES changed lines, as a thin place. */
function thinWholeFile(file: DiffFile): ThinPlace | null {
  const changed = file.stats.added + file.stats.removed;
  return changed > WHOLE_WARN_LINES
    ? { rel: file.rel, ref: file.rel, kind: 'whole', lines: changed }
    : null;
}

/** The lines of a hunk's side that the ranges on that side point at. */
function touchedLines(ranges: LineSpan[], side: Side, span: { start: number; end: number }) {
  const touched = new Set<number>();
  for (const range of ranges.filter((one) => toSide(one.side) === side)) {
    for (
      let line = Math.max(range.start, span.start);
      line <= Math.min(range.end, span.end);
      line++
    ) {
      touched.add(line);
    }
  }
  return touched;
}

/** A big hunk that something points at, but under THIN_SHARE of it, as a thin place; null for any other hunk. */
function thinHunkOf(rel: string, hunk: DiffHunk, fileRanges: LineSpan[]): ThinPlace | null {
  const ref = hunkRef(rel, hunk);
  const side: Side = /:L\d/.test(ref) ? 'L' : 'R';
  const sides = sidesOf(hunk);
  const span = sides[side];
  const lines = span.end - span.start + 1;
  if (lines < BIG_HUNK_LINES) {
    return null;
  }
  const pointed = fileRanges.filter((range) => overlaps(range, sides[toSide(range.side)]));
  if (!pointed.length) {
    return null; // uncovered
  }
  const touched = touchedLines(pointed, side, span);
  return touched.size < lines * THIN_SHARE
    ? { rel, ref, kind: 'hunk', lines, covered: touched.size }
    : null;
}
