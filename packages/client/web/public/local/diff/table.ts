/*
 * One file's diff table, drawn from its rows (rows.ts) with the same DOM shapes as GitHub's /changes page (line cells with
 * data-line-anchor), so the story panel runs on it unchanged. Unified or split, with the lines highlighted when highlight.js has
 * loaded. A line number opens the note form under its line: one listener on the table, not one on each of thousands of cells.
 */
import { html } from '/assets/preact.mjs';
import { LinkButton } from '/assets/ui-kit/components/link-button.ts';
import { openEditor, openRun, expandGap } from '/assets/local/actions.ts';
import { usage } from '/assets/local/page.ts';
import { plural } from '/assets/terms/text.ts';
import { columnCount, foldText, type FoldRow, type Shown } from './rows.ts';
import { EXPAND_STEP, type Direction } from './expand.ts';
import { EditorRowView, NoteRowView } from './notes.ts';
import { hunkMarks, markHtml, markPieces, type Range } from './wordmarks.ts';
import type { Highlights } from './highlights.ts';
import type { SplitHalf } from './split.ts';
import type { DiffHunk, LocalFile } from '/assets/types.ts';
import type { Side } from '/assets/terms/line-refs.ts';

const SIGN = { ctx: ' ', del: '-', add: '+' };

const hunkHeader = (hunk: DiffHunk) =>
  `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.header || ''}`;

const numberCell = (file: LocalFile, side: Side, number: number, extra = '') =>
  html`<td class="ou-local-num${extra}" data-line-anchor="diff-${file.sha}${side}${number}" data-side=${side} data-line=${number} title="Add a fix-before-push note">${number}</td>`;

/**
 * A line's code cell: the sign, then the code. `highlighted` is the line's HTML from highlight.js (highlights.ts), which escapes the
 * text, and it is the only HTML this component takes: a line with none is drawn from its own text, which Preact escapes.
 */
function codeCell(cell: {
  className: string;
  sign: string;
  text: string;
  highlighted: string | null | undefined;
  marks?: readonly Range[];
}) {
  const { className, sign, text, highlighted, marks } = cell;
  if (highlighted != null) {
    const shown = marks ? markHtml(highlighted, marks) : highlighted;
    const content = `<span class="ou-local-sign">${sign}</span>${shown}`;
    return html`<td class=${className} dangerouslySetInnerHTML=${{ __html: content }}></td>`;
  }
  if (marks) {
    const pieces = markPieces(text, marks).map((piece) =>
      piece.marked ? html`<mark class="ou-word">${piece.text}</mark>` : piece.text,
    );
    return html`<td class=${className}><span class="ou-local-sign">${sign}</span>${pieces}</td>`;
  }
  return html`<td class=${className}><span class="ou-local-sign">${sign}</span>${text}</td>`;
}

/** Word marks of a hunk's changed line pairs, kept for its lines (a new diff makes new lines). */
const markCache = new WeakMap<readonly string[], [Map<number, Range[]>?, Map<number, Range[]>?]>();
function marksOf(hunk: DiffHunk, i: number, hideWhitespace: boolean): readonly Range[] | undefined {
  const slot = hideWhitespace ? 1 : 0;
  const kept = markCache.get(hunk.lines) || [];
  kept[slot] ||= hunkMarks(hunk.lines, hideWhitespace);
  markCache.set(hunk.lines, kept);
  return kept[slot]!.get(i);
}

const lineOf = (highlights: Highlights, hunkIndex: number, i: number) =>
  highlights && highlights[hunkIndex] ? highlights[hunkIndex][i] : null;

/**
 * GitHub-style buttons for the lines nobody has seen: the gap above a hunk (`hidden` of them; a short one has Expand all
 * alone, the first has no Expand down since nothing is above it), or the end of the file after the last hunk (`hidden` null: its
 * size isn't known, so Expand to end).
 */
function ExpandButtons(props: {
  rel: string;
  index: number;
  hidden: number | null;
  first?: boolean;
}) {
  const { rel, index, hidden, first } = props;
  const button = (direction: Direction, label: string, name: string) =>
    html`<${LinkButton} type="button" data-expand=${direction} aria-label=${`${label} (${name})`} onClick=${() => expandGap(rel, index, direction)}>${label}</${LinkButton}>`;
  const later = button('down', `Expand down ${EXPAND_STEP}`, 'lines after the hunk above');
  const earlier = button('up', `Expand up ${EXPAND_STEP}`, 'lines before the hunk below');
  if (hidden === null) {
    return html`<span class="ou-local-expand">${later}${button('all', 'Expand to end', 'to the end of the file')}</span>`;
  }
  const all = button('all', `Expand all ${plural(hidden, 'line')}`, 'every line in the gap');
  if (hidden <= EXPAND_STEP) {
    return html`<span class="ou-local-expand">${all}</span>`;
  }
  return html`<span class="ou-local-expand">${first ? null : later}${earlier}${all}</span>`;
}

function FoldRowView(props: {
  row: FoldRow;
  rel: string;
  split: boolean;
  stepName: (step: number) => string;
}) {
  const { row, rel } = props;
  return html`<tr class="ou-local-narrow"><td colspan=${columnCount(props.split)}>${foldText(row, props.stepName)}<button type="button" data-narrow-open onClick=${() => openRun(rel, row.rows)}>Show</button></td></tr>`;
}

interface TableContext {
  file: LocalFile;
  split: boolean;
  highlights: Highlights;
  stepName: (step: number) => string;
  hideWhitespace: boolean;
}

type RowOf<K extends Shown['kind']> = Extract<Shown, { kind: K }>;

const outOf = (row: Shown) => (row.hidden ? ' ou-local-out' : '');

function hunkRowView(row: RowOf<'hunk'>, { file, split }: TableContext) {
  const out = outOf(row);
  const expand = row.above
    ? html`<${ExpandButtons} rel=${file.rel} index=${row.index} hidden=${row.above} first=${row.index === 0} />`
    : null;
  return split
    ? html`<tr key=${row.key} class="ou-local-hunk${out}"><td class="ou-local-num"></td><td class="ou-local-code" colspan="3">${hunkHeader(row.hunk)}${expand}</td></tr>`
    : html`<tr key=${row.key} class="ou-local-hunk${out}"><td class="ou-local-num"></td><td class="ou-local-num"></td><td class="ou-local-code">${hunkHeader(row.hunk)}${expand}</td></tr>`;
}

function infoRowView(row: RowOf<'info'>, { split }: TableContext) {
  const out = outOf(row);
  return split
    ? html`<tr key=${row.key} class="ou-local-info${out}"><td class="ou-local-num"></td><td class="ou-local-code" colspan="3">${row.text}</td></tr>`
    : html`<tr key=${row.key} class="ou-local-info${out}"><td class="ou-local-num"></td><td class="ou-local-num"></td><td class="ou-local-code">${row.text}</td></tr>`;
}

function lineRowView(row: RowOf<'line'>, { file, highlights, hideWhitespace }: TableContext) {
  const out = outOf(row);
  const code = (sign: string) =>
    codeCell({
      className: 'ou-local-code',
      sign,
      text: row.text,
      highlighted: lineOf(highlights, row.hunkIndex, row.i),
      marks: marksOf(file.hunks[row.hunkIndex], row.i, hideWhitespace),
    });
  if (row.sign === ' ') {
    return html`<tr key=${row.key} class="ou-local-line ou-local-ctx${out}">${numberCell(file, 'L', row.oldNum as number)}${numberCell(file, 'R', row.newNum as number)}${code(' ')}</tr>`;
  }
  if (row.sign === '-') {
    return html`<tr key=${row.key} class="ou-local-line ou-local-del${out}">${numberCell(file, 'L', row.oldNum as number)}<td class="ou-local-num"></td>${code('-')}</tr>`;
  }
  return html`<tr key=${row.key} class="ou-local-line ou-local-add${out}"><td class="ou-local-num"></td>${numberCell(file, 'R', row.newNum as number)}${code('+')}</tr>`;
}

function pairRowView(row: RowOf<'pair'>, { file, highlights, hideWhitespace }: TableContext) {
  const half = (side: Side, cell: SplitHalf | null | undefined, right: boolean) => {
    const rightNumber = right ? ' ou-local-rnum' : '';
    if (!cell) {
      return html`<td class="ou-local-num ou-local-n-empty${rightNumber}"></td><td class="ou-local-code ou-local-c-empty"></td>`;
    }
    return [
      numberCell(file, side, cell.num, ` ou-local-n-${cell.kind}${rightNumber}`),
      codeCell({
        className: `ou-local-code ou-local-c-${cell.kind}`,
        sign: SIGN[cell.kind],
        text: cell.text,
        highlighted: lineOf(highlights, row.hunkIndex, cell.i),
        marks: marksOf(file.hunks[row.hunkIndex], cell.i, hideWhitespace),
      }),
    ];
  };
  return html`<tr key=${row.key} class="ou-local-line ou-local-pair${outOf(row)}">${half('L', row.row.left, false)}${half('R', row.row.right, true)}</tr>`;
}

function rowView(row: Shown, context: TableContext) {
  const { file, split, stepName, hideWhitespace } = context;
  switch (row.kind) {
    case 'hunk':
      return hunkRowView(row, context);
    case 'gap':
      return html`<tr key=${row.key} class="ou-local-hunk ou-local-gap"><td colspan=${columnCount(split)}><${ExpandButtons} rel=${file.rel} index=${row.index} hidden=${null} /></td></tr>`;
    case 'message':
      return html`<tr key=${row.key} class="ou-local-info"><td colspan=${columnCount(split)}>${row.text}</td></tr>`;
    case 'info':
      return infoRowView(row, context);
    case 'line':
      return lineRowView(row, context);
    case 'pair':
      return pairRowView(row, context);
    case 'note':
      return html`<${NoteRowView} key=${row.key} row=${row} split=${split} hideWhitespace=${hideWhitespace} />`;
    case 'editor':
      return html`<${EditorRowView} key=${row.key} row=${row} split=${split} />`;
    case 'fold':
      return html`<${FoldRowView} key=${row.key} row=${row} rel=${file.rel} split=${split} stepName=${stepName} />`;
  }
}

export function DiffTable(props: TableContext & { rows: Shown[] }) {
  const { file, split, rows } = props;
  const click = (event: Event) => {
    const cell = (event.target as Element).closest?.('td.ou-local-num[data-line-anchor]');
    if (cell) {
      usage.count('local.line.open');
      openEditor(
        file.rel,
        cell.getAttribute('data-side') as Side,
        Number(cell.getAttribute('data-line')),
      );
    }
  };
  const columns = split
    ? html`<col class="ou-local-col-num" /><col /><col class="ou-local-col-num" /><col />`
    : html`<col class="ou-local-col-num" /><col class="ou-local-col-num" /><col />`;
  return html`<table class=${split ? 'ou-local-diff ou-local-split' : 'ou-local-diff'} onClick=${click}><colgroup>${columns}</colgroup><tbody>${rows.map((row) => rowView(row, props))}</tbody></table>`;
}
