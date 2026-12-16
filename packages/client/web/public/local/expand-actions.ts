/*
 * Expand: the unchanged lines between hunks. The click's call to the bridge for the file's lines, and the change to the store that
 * puts them in (the joining itself is diff/expand.ts).
 */
import { ROUTES } from '/assets/contracts/routes.ts';
import { bridge, PARAMS, page } from '/assets/local/page.ts';
import { store, storyOf, type EditorState, type LocalState } from '/assets/local/store.ts';
import { fileByRel, patchFile } from '/assets/local/file-state.ts';
import { rowKeyFor } from '/assets/local/diff/rows.ts';
import { expandHunks, type Direction } from '/assets/local/diff/expand.ts';
import { highlightFile } from '/assets/local/diff/syntax.ts';
import type { DiffHunk, LocalFile } from '/assets/types.ts';

/** A file's lines at the head, asked once on the first Expand (the clicks that come while it loads wait for the same answer). */
const texts = new Map<string, Promise<string[]>>();

function linesOf(rel: string, head: string): Promise<string[]> {
  const key = `${head}|${rel}`;
  let pending = texts.get(key);
  if (!pending) {
    pending = bridge
      .ask(ROUTES.fileLines, { params: PARAMS, body: { path: rel, head_oid: head } })
      .then((answer) => answer.lines);
    pending.catch(() => texts.delete(key)); // asked again on the next click
    texts.set(key, pending);
  }
  return pending;
}

const gapIndexOf = (hunks: readonly DiffHunk[], below: DiffHunk | null) =>
  below
    ? hunks.findIndex(
        (hunk) => hunk.oldStart === below.oldStart && hunk.newStart === below.newStart,
      )
    : hunks.length;

function reachedEnd(
  before: readonly DiffHunk[],
  after: readonly DiffHunk[],
  gap: number,
  text: number,
) {
  if (gap !== before.length) {
    return false;
  }
  return (
    after === before || after[after.length - 1].newStart + after[after.length - 1].newLines > text
  );
}

function editorsOnRows(editors: EditorState[], rel: string, next: LocalFile, split: boolean) {
  const out: EditorState[] = [];
  for (const editor of editors) {
    if (editor.rel !== rel) {
      out.push(editor);
      continue;
    }
    const row = rowKeyFor(next, split, editor.side, editor.line);
    if (row !== null) {
      out.push({ ...editor, row, key: `${rel}|${row}` });
    }
  }
  return out;
}

function expandedState(
  state: LocalState,
  open: { file: LocalFile; next: LocalFile; split: boolean; added: number[]; ended: boolean },
): Partial<LocalState> {
  const { file, next, split, added, ended } = open;
  const rel = file.rel;
  const before = state.expansion[rel];
  const { [rel]: _closed, ...opened } = state.opened;
  return {
    editors: editorsOnRows(state.editors, rel, next, split),
    opened,
    expansion: {
      ...state.expansion,
      [rel]: {
        free: new Set([...(before ? before.free : []), ...added]),
        highlights:
          next.hunks === file.hunks && before ? before.highlights : highlightFile(next, page.hljs),
        ended: ended || !!before?.ended,
      },
    },
  };
}

/**
 * Opens the gap above hunk `index` of a file (`index` = its hunk count for the lines after the last one): up or down by a step,
 * or all of it. The hunks are replaced by the longer ones (expand.ts), so every row, anchor and note works on them as on
 * any other line. The rows' keys shift, so an open note form of the file is put on its line's new row, and the file's
 * opened narrowing folds are closed. The lines are shown in every chapter's step, and the file is highlighted again.
 */
export async function expandGap(rel: string, index: number, direction: Direction) {
  const head = storyOf().local.head_oid;
  const clicked = fileByRel(rel);
  if (!head || !clicked) {
    return;
  }
  // the gap is named by the hunk below it (its start), not by `index`: clicks that wait for the same lines open gaps
  // one after the other, and the hunks have changed by the time a later one is applied
  const below = index < clicked.hunks.length ? clicked.hunks[index] : null;
  let text: string[];
  try {
    text = await linesOf(rel, head);
  } catch (err) {
    alert(`Couldn't load lines: ${(err as Error).message}`);
    return;
  }
  const file = fileByRel(rel);
  if (!file || storyOf().local.head_oid !== head) {
    return; // the story was read again while the lines came
  }
  const gap = gapIndexOf(file.hunks, below);
  if (gap < 0) {
    return; // the hunk below it has changed since (this gap was opened by another click)
  }
  const { hunks, added } = expandHunks(file.hunks, text, gap, direction);
  const ended = reachedEnd(file.hunks, hunks, gap, text.length);
  if (hunks === file.hunks && !ended) {
    return;
  }
  const next = { ...file, hunks };
  const split = storyOf().local.diff_view === 'split';
  patchFile(rel, { hunks });
  store.set((state) => expandedState(state, { file, next, split, added, ended }));
  store.flush();
}
