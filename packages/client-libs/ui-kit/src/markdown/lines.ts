export const LIST_ITEM = /^(\s*)(\d+[.)]|[-*+])\s+(.*)$/;
export const HEADING = /^(#{1,6})\s+(.*)$/;
export const FENCE = /^\s*```/;
export const QUOTE = /^\s*>/;
/** A line that opens a block of its own: a table's header can't be one, and a table's body ends at one. */
export const startsBlock = (line: string): boolean =>
  FENCE.test(line) || QUOTE.test(line) || HEADING.test(line) || LIST_ITEM.test(line);

/** A fenced code block opening on line `start`: its lines, and the index of the closing fence (the end of the text when it has none). */
export function fencedLines(lines: string[], start: number): { body: string[]; end: number } {
  const body: string[] = [];
  let end = start + 1;
  while (end < lines.length && !FENCE.test(lines[end])) {
    body.push(lines[end++]);
  }
  return { body, end };
}

/** A quote starting on line `start`: its lines without their ">", and the index of its last line. */
export function quotedLines(lines: string[], start: number): { body: string[]; end: number } {
  const body: string[] = [];
  let end = start;
  while (end < lines.length && QUOTE.test(lines[end])) {
    body.push(lines[end++].replace(/^\s*> ?/, ''));
  }
  return { body, end: end - 1 };
}

/** After a blank line, a list goes on only when the next line is an item or is indented under one. */
export function listGoesOn(next: string): boolean {
  return /^\s+\S/.test(next) || /^\s*(\d+[.)]|[-*+])\s/.test(next);
}
