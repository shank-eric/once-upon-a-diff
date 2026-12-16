/*
 * A file's diff rows before notes and folds (rows.ts adds those), and where its line numbers are. No DOM here, so node can test it.
 */
import { splitRows, type SplitRow } from './split.ts';
import { gapsOf } from './expand.ts';
import type { DiffHunk, LocalFile } from '/assets/types.ts';
import type { Side } from '/assets/terms/line-refs.ts';

type Sign = ' ' | '-' | '+';

/** A row of the diff, before notes and folds. */
export type BaseRow =
  /** `above` is how many lines of the file lie unseen between this hunk and the one before it (or the top of the file) */
  | { kind: 'hunk'; key: string; hunk: DiffHunk; index: number; above: number }
  /** a unified line: its numbers are null on the side it isn't on. `hunkIndex` and `i` say where its highlighted HTML is. */
  | {
      kind: 'line';
      key: string;
      hunkIndex: number;
      i: number;
      sign: Sign;
      oldNum: number | null;
      newNum: number | null;
      text: string;
    }
  | { kind: 'pair'; key: string; hunkIndex: number; row: SplitRow }
  | { kind: 'info'; key: string; text: string; hunkIndex?: number }
  | { kind: 'message'; key: string; text: string }
  /** the end of the file's lines, after the last hunk: where Expand down goes on */
  | { kind: 'gap'; key: string; index: number };

/** A file's rows before notes and folds, and where its line numbers are: `L12` and `R14` to the row that draws that number. */
export interface Base {
  rows: BaseRow[];
  anchors: Map<string, number>;
}

/** Kept for a file's hunks, which are the same array while only its Viewed marks change (a mark makes a new file). */
const bases = new WeakMap<object, { split: boolean; shape: string; base: Base }>();

const isSign = (sign: string): sign is Sign => sign === ' ' || sign === '-' || sign === '+';

function messageOf(file: LocalFile): string | null {
  if (file.binary) {
    return 'Binary file';
  }
  if (file.whitespace_only) {
    return 'Only whitespace changes, hidden. Turn off Hide whitespace to see them.';
  }
  if (file.hunks.length) {
    return null;
  }
  return file.kind === 'renamed' ? 'Renamed without changes' : 'No changed lines';
}

interface Builder {
  rows: BaseRow[];
  anchor: (side: Side, num: number | null | undefined) => void;
}

function splitHunkRows(hunk: DiffHunk, hunkIndex: number, { rows, anchor }: Builder) {
  splitRows(hunk).forEach((row, pairIndex) => {
    const key = `p${hunkIndex}:${pairIndex}`;
    if (row.info) {
      rows.push({ kind: 'info', key, text: row.info, hunkIndex });
      return;
    }
    anchor('L', row.left?.num);
    anchor('R', row.right?.num);
    rows.push({ kind: 'pair', key, hunkIndex, row });
  });
}

function unifiedHunkRows(hunk: DiffHunk, hunkIndex: number, { rows, anchor }: Builder) {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  hunk.lines.forEach((line, i) => {
    const sign = line[0];
    const key = `l${hunkIndex}:${i}`;
    if (!isSign(sign)) {
      rows.push({ kind: 'info', key, text: line.slice(1), hunkIndex });
      return;
    }
    const hasOld = sign !== '+';
    const hasNew = sign !== '-';
    if (hasOld) {
      anchor('L', oldLine);
    }
    if (hasNew) {
      anchor('R', newLine);
    }
    rows.push({
      kind: 'line',
      key,
      hunkIndex,
      i,
      sign,
      oldNum: hasOld ? oldLine++ : null,
      newNum: hasNew ? newLine++ : null,
      text: line.slice(1),
    });
  });
}

/** The rows of a file's diff, and where its line numbers are. Kept for the hunks and split flag it was made for. */
export function baseRows(file: LocalFile, split: boolean): Base {
  const known = bases.get(file.hunks);
  const shape = `${file.binary}|${file.whitespace_only}|${file.kind}`;
  if (known && known.split === split && known.shape === shape) {
    return known.base;
  }
  const rows: BaseRow[] = [];
  const anchors = new Map<string, number>();
  const anchor = (side: Side, num: number | null | undefined) => {
    if (num != null && !anchors.has(`${side}${num}`)) {
      anchors.set(`${side}${num}`, rows.length);
    }
  };
  const message = messageOf(file);
  if (message === null) {
    const above = new Map(gapsOf(file.hunks).map((gap) => [gap.index, gap.hidden ?? 0]));
    file.hunks.forEach((hunk, hunkIndex) => {
      rows.push({
        kind: 'hunk',
        key: `h${hunkIndex}`,
        hunk,
        index: hunkIndex,
        above: above.get(hunkIndex) ?? 0,
      });
      (split ? splitHunkRows : unifiedHunkRows)(hunk, hunkIndex, { rows, anchor });
    });
  } else {
    rows.push({ kind: 'message', key: 'm', text: message });
  }
  const base = { rows, anchors };
  bases.set(file.hunks, { split, shape, base });
  return base;
}

/** The key of the row that draws a line number (an editor opens on it), or null when this diff doesn't draw it. */
export function rowKeyFor(
  file: LocalFile,
  split: boolean,
  side: Side,
  line: number,
): string | null {
  const { rows, anchors } = baseRows(file, split);
  const pos = anchors.get(`${side}${line}`);
  return pos === undefined ? null : rows[pos].key;
}
