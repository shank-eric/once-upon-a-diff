/*
 * The rows of one file's diff table, as data. The table draws from this list (table.ts) and the page's actions read it (an
 * editor opens on the row of a line number, a jump from the panel opens the fold that holds a line), so nothing reads rows
 * back off the DOM. The order is the table's: the file's hunks, with an open note form and then the notes under their line
 * (the notes of one line come out the last first, as they were put in the table one after the other, each straight under the
 * line), the notes whose line this diff doesn't draw under the first row, and a "⋯ N lines" row before each run of lines a
 * chapter doesn't tell (narrow.ts). A hunk row says how many unseen lines lie above it (`above`, for its Expand buttons), and a
 * last "gap" row carries the Expand control for the lines after the last hunk (expand.ts). No DOM here, so node can test it.
 */
import { gapsOf } from './expand.ts';
import { baseRows, type BaseRow } from './base-rows.ts';
import { claimsOf, narrowRows, type Claims, type NarrowRow, type NarrowRun } from './narrow.ts';
import { plural } from '/assets/terms/text.ts';
import type { LocalFile, LocalNote } from '/assets/types.ts';
import type { EditorState } from '/assets/local/store.ts';

export { baseRows, rowKeyFor } from './base-rows.ts';

type Row = BaseRow | NoteRow | EditorRow | FoldRow;
type RowOf<K extends Row['kind']> = Extract<Row, { kind: K }>;
export interface NoteRow {
  kind: 'note';
  key: string;
  note: LocalNote;
  /** the note's line isn't in this diff */
  away: boolean;
}
export interface EditorRow {
  kind: 'editor';
  key: string;
  editor: EditorState;
}
export interface FoldRow {
  kind: 'fold';
  key: string;
  /** the fold's own key: its first row's */
  run: string;
  /** the keys of the rows it hides, what `opened` holds once it is opened */
  rows: string[];
  lines: number;
  steps: number[];
}
export type Shown = Row & { hidden: boolean; run?: string };

/** How many columns a row spans. */
export const columnCount = (split: boolean) => (split ? 4 : 3);

const lineModel = (row: RowOf<'line'>, free: ReadonlySet<number> | undefined): NarrowRow => ({
  type: 'line',
  L: row.oldNum,
  R: row.newNum,
  add: row.sign === '+',
  free: row.newNum !== null && !!free?.has(row.newNum),
});

const pairModel = (row: RowOf<'pair'>, free: ReadonlySet<number> | undefined): NarrowRow => {
  const right = row.row.right;
  return {
    type: 'line',
    L: row.row.left ? row.row.left.num : null,
    R: right ? right.num : null,
    add: right?.kind === 'add',
    free: !!right && !!free?.has(right.num),
  };
};

/** One row as narrowRows reads it. */
function modelOf(row: Row, free: ReadonlySet<number> | undefined): NarrowRow {
  switch (row.kind) {
    case 'hunk':
      return { type: 'hunk' };
    case 'gap':
      return { type: 'gap' };
    case 'note':
    case 'editor':
      return { type: 'note' };
    case 'line':
      return lineModel(row, free);
    case 'pair':
      return pairModel(row, free);
    default:
      return { type: 'info' };
  }
}

export interface RowsInput {
  file: LocalFile;
  split: boolean;
  /** this file's notes */
  notes: readonly LocalNote[];
  /** this file's open note forms */
  editors: readonly EditorState[];
  claims: Claims;
  step: { n: number; all: boolean } | null;
  /** the keys of the rows of this file's folds the reviewer opened */
  opened: Readonly<Record<string, true>> | undefined;
  /** the new-side numbers of the lines the reviewer expanded: shown in every step */
  free?: ReadonlySet<number>;
  /** the file's text has been shown to its end: no Expand after the last hunk */
  ended?: boolean;
  /** "chapter 2": how a step is named in a fold's text, drawn by the table */
  stepName?: (step: number) => string;
}

const chaptersOf = new WeakMap<object, Claims>();
/** claimsOf for a story's chapters, kept for the chapters it was made from. */
export function claimsFor(chapters: Parameters<typeof claimsOf>[0]): Claims {
  if (!chapters) {
    return claimsOf(chapters);
  }
  let claims = chaptersOf.get(chapters);
  if (!claims) {
    claims = claimsOf(chapters);
    chaptersOf.set(chapters, claims);
  }
  return claims;
}

/** The keys of the hidden rows in one folded run: what opening the run shows. */
export const hiddenKeysOfRun = (shown: Shown[], run: string): string[] =>
  shown.filter((row) => row.run === run && row.hidden).map((row) => row.key);

/** What goes under each base row (by its position): its open note forms first, then its notes, last first. */
function rowsUnder(
  base: readonly BaseRow[],
  anchors: ReadonlyMap<string, number>,
  editors: readonly EditorState[],
  notes: readonly LocalNote[],
): Map<number, Row[]> {
  const under = new Map<number, Row[]>();
  const put = (pos: number, row: Row) => {
    const list = under.get(pos);
    if (list) {
      list.push(row);
    } else {
      under.set(pos, [row]);
    }
  };
  for (const editor of editors) {
    const pos = base.findIndex((row) => row.key === editor.row);
    if (pos >= 0) {
      put(pos, { kind: 'editor', key: `e:${editor.key}`, editor });
    }
  }
  const noteRows: [number, NoteRow][] = [];
  for (const note of notes) {
    const cell = note.line ? anchors.get(`${note.side}${note.line}`) : undefined;
    noteRows.push([
      cell ?? 0,
      { kind: 'note', key: `n${note.id}`, note, away: !!note.line && cell === undefined },
    ]);
  }
  // each note went in straight under its row, so the last of a row's notes is the first drawn
  for (const [pos, row] of noteRows.reverse()) {
    put(pos, row);
  }
  return under;
}

/**
 * The shown rows with each narrowing run folded: a run's rows are marked hidden, and an unopened run is replaced by its fold row.
 * An opened fold holds each of its rows' keys, so a note or form that splits it leaves both halves open, and a fold that has
 * any of them open is open (taking a note away can join an opened fold to a closed one).
 */
function foldRuns(
  rows: readonly Row[],
  shown: Shown[],
  runs: readonly NarrowRun[],
  opened: RowsInput['opened'],
): Shown[] {
  const result: Shown[] = [];
  let pos = 0;
  for (const run of runs) {
    for (; pos < run.from; pos++) {
      result.push(shown[pos]);
    }
    const runKey = rows[run.from].key;
    const keys = rows.slice(run.from, run.to + 1).map((row) => row.key);
    const open = !!opened && keys.some((key) => opened[key]);
    let lines = 0;
    for (let i = run.from; i <= run.to; i++) {
      shown[i].run = runKey;
      shown[i].hidden = !open;
      if (rows[i].kind === 'line' || rows[i].kind === 'pair') {
        lines++;
      }
    }
    if (!open) {
      result.push({
        kind: 'fold',
        key: `f:${runKey}`,
        run: runKey,
        rows: keys,
        lines,
        steps: run.steps,
        hidden: false,
      });
    }
  }
  for (; pos < shown.length; pos++) {
    result.push(shown[pos]);
  }
  return result;
}

/** Every row of a file's table, in order, each with whether the step's narrowing hides it. */
export function rowsFor(input: RowsInput): Shown[] {
  const { file, split, notes, editors, claims, step, opened, free, ended } = input;
  const { rows: base, anchors } = baseRows(file, split);
  const under = rowsUnder(base, anchors, editors, notes);
  const rows: Row[] = [];
  base.forEach((row, pos) => {
    rows.push(row, ...(under.get(pos) ?? []));
  });
  if (!ended && gapsOf(file.hunks).some((gap) => gap.index === file.hunks.length)) {
    rows.push({ kind: 'gap', key: 'g', index: file.hunks.length });
  }
  const shown: Shown[] = rows.map((row) => ({ ...row, hidden: false }));
  if (!step || step.all || !step.n) {
    return shown;
  }
  const { hidden, runs } = narrowRows(
    rows.map((row) => modelOf(row, free)),
    claims,
    file.rel,
    step.n,
  );
  hidden.forEach((out, i) => {
    shown[i].hidden = out;
  });
  return foldRuns(rows, shown, runs, opened);
}

/** What a fold row says: "⋯ 3 lines told in chapter 2". */
export function foldText(fold: FoldRow, stepName: (step: number) => string): string {
  const who = fold.steps.length
    ? `told in ${fold.steps.map(stepName).join(', ')}`
    : 'from other chapters';
  return `⋯ ${plural(fold.lines, 'line')} ${who}`;
}
