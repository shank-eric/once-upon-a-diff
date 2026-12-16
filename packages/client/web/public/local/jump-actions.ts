/*
 * The panel's steps and jumps: lines other chapters tell fold away (narrow, unnarrow), Show opens a fold (openRun), and a jump to
 * a line opens the folds that hide it (reveal).
 */
import { store, storyOf, type LocalState } from '/assets/local/store.ts';
import { fileByRel, isFolded } from '/assets/local/file-state.ts';
import { baseRows, claimsFor, hiddenKeysOfRun, rowsFor } from '/assets/local/diff/rows.ts';
import type { LocalFile } from '/assets/types.ts';
import type { Side } from '/assets/terms/line-refs.ts';

/** Called by the panel after each filter pass. Only a new step (or a redraw) changes the tables, so the folds the reviewer opens stay open. */
export function narrow({ n, all }: { n: number; all: boolean }) {
  const next = all || !n ? null : { n, all };
  const now = store.get().step;
  if (next === null ? now === null : now !== null && now.n === n && now.all === all) {
    return;
  }
  store.set({ step: next, opened: {} });
  store.flush();
}

/** The panel closed: the tables are whole again. */
export function unnarrow() {
  store.set({ step: null, opened: {} });
  store.flush();
}

/** Show was clicked on a fold: its rows (their keys) are opened. */
export function openRun(rel: string, keys: string[]) {
  store.set((state) => ({
    opened: {
      ...state.opened,
      [rel]: { ...state.opened[rel], ...Object.fromEntries(keys.map((key) => [key, true])) },
    },
  }));
}

/** Is `line` still within a jump to start..end? A jump looks at most 400 lines on from its start. */
const withinJump = (line: number, start: number, end: number | undefined) =>
  line <= Math.max(start, end || start) && line < start + 400;

interface Jump {
  file: LocalFile;
  step: NonNullable<LocalState['step']>;
  side: Side;
  start: number;
  end: number | undefined;
}

/** The keys of the rows in the folds that hide a jump's lines, which Show would open. */
function foldsHiding(state: LocalState, jump: Jump): Record<string, true> {
  const { file, step, side, start, end } = jump;
  const rel = file.rel;
  const local = storyOf(state).local;
  const split = local.diff_view === 'split';
  const expanded = state.expansion[rel];
  const shown = rowsFor({
    file,
    split,
    notes: local.notes.filter((note) => note.path === rel),
    editors: state.editors.filter((editor) => editor.rel === rel),
    claims: claimsFor(storyOf(state).chapters),
    step,
    opened: state.opened[rel],
    free: expanded?.free,
    ended: !!expanded?.ended,
  });
  const { anchors, rows } = baseRows(file, split);
  const byKey = new Map(shown.map((row) => [row.key, row]));
  const open: Record<string, true> = {};
  const seen = new Set<string>();
  for (let line = start; withinJump(line, start, end); line++) {
    const pos = anchors.get(`${side}${line}`);
    const row = pos === undefined ? undefined : byKey.get(rows[pos].key);
    if (row && row.hidden && row.run && !seen.has(row.run)) {
      seen.add(row.run);
      for (const key of hiddenKeysOfRun(shown, row.run)) {
        open[key] = true;
      }
    }
  }
  return open;
}

/** A jump from the panel to a file or its lines: unfold the file (Viewed files fold) and open the folds that hold the lines. Viewed stays as it is. Nothing is changed (and nothing drawn again) when it is all open already. */
export function reveal(rel: string, side?: Side, start?: number, end?: number) {
  const file = fileByRel(rel);
  if (!file) {
    return;
  }
  const state = store.get();
  const patch: Partial<LocalState> = {};
  if (isFolded(state, file)) {
    patch.folds = { ...state.folds, [rel]: false };
  }
  // only a step that hides some lines folds any of them away
  const narrowed = state.step && !state.step.all ? state.step : null;
  if (narrowed && side && Number.isFinite(start)) {
    const open = foldsHiding(state, { file, step: narrowed, side, start: start as number, end });
    if (Object.keys(open).length) {
      patch.opened = { ...state.opened, [rel]: { ...state.opened[rel], ...open } };
    }
  }
  if (Object.keys(patch).length) {
    store.set(patch);
    store.flush();
  }
}
