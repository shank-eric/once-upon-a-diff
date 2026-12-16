import type { Html } from '@once-upon-a-diff/terms/html';
import { startsBlock } from './lines.ts';

const TABLE_DELIMITER_CELL = /^\s*(:?)-+(:?)\s*$/;
/** A table over either limit is not drawn as one (a short row is padded to the header, so columns x rows is the cost). */
export const TABLE_MAX_COLUMNS = 64;
export const TABLE_MAX_ROWS = 500;
// the cells (padded, header included) all the tables of one render may emit; a table that would pass it stays text
export const TABLE_MAX_CELLS = 40_000;

/** A table row's cells: the outer pipes are optional, and `\|` is a pipe inside a cell, not a break. */
function tableCells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) {
    text = text.slice(1);
  }
  if (text.endsWith('|') && !text.endsWith('\\|')) {
    text = text.slice(0, -1);
  }
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/** The alignment of each column a delimiter row (`|:--|:-:|--:|`) gives, or null when the line is not one. */
function tableAlignments(line: string): (string | null)[] | null {
  if (!line.includes('-') || !line.includes('|')) {
    return null;
  }
  const aligns: (string | null)[] = [];
  for (const cell of tableCells(line)) {
    const match = TABLE_DELIMITER_CELL.exec(cell);
    if (!match) {
      return null;
    }
    const [, left, right] = match;
    if (left && right) {
      aligns.push('center');
    } else if (right) {
      aligns.push('right');
    } else {
      aligns.push(left ? 'left' : null);
    }
  }
  return aligns;
}

/** The alignments of the table whose header is line `start`, or null when the lines there aren't a table (or sit inside a run already found to be text). */
export function tableHeaderAt(
  lines: string[],
  start: number,
  notTableUntil: number,
): (string | null)[] | null {
  const line = lines[start];
  const aligns =
    line.includes('|') && !startsBlock(line) ? tableAlignments(lines[start + 1] ?? '') : null;
  const fits =
    !!aligns && aligns.length <= TABLE_MAX_COLUMNS && tableCells(line).length === aligns.length;
  return start >= notTableUntil && fits ? aligns : null;
}

/** The index of the line after the body of the table whose header is line `start`. */
export function tableEnd(lines: string[], start: number): number {
  let next = start + 2;
  while (
    next < lines.length &&
    lines[next].includes('|') &&
    lines[next].trim() &&
    !startsBlock(lines[next])
  ) {
    next++;
  }
  return next;
}

export function tableHtml(
  aligns: (string | null)[],
  lines: string[],
  inline: (text: string) => Html,
): string {
  const cell = (tag: 'th' | 'td', text: string, column: number) =>
    `<${tag}${aligns[column] ? ` data-align="${aligns[column]}"` : ''}>${inline(text)}</${tag}>`;
  const row = (tag: 'th' | 'td', cells: string[]) =>
    `<tr>${aligns.map((align, column) => cell(tag, cells[column] ?? '', column)).join('')}</tr>`;
  const body = lines.slice(1).map((text) => row('td', tableCells(text)));
  return `<div class="ou-table"><table><thead>${row('th', tableCells(lines[0]))}</thead><tbody>${body.join('')}</tbody></table></div>`;
}
