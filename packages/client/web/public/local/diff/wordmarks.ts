/*
 * Word-level marks inside a changed line pair: in a hunk, a run of removed lines followed by a run of added lines is paired line
 * by line (the way split.ts pairs them), and each pair's changed words get a range, so the table can mark them. A pair that has
 * little in common is skipped (the whole line is the change). `markHtml` puts the marks into a line's highlight.js HTML without
 * touching its spans. No DOM here, so node can test it.
 */

/** [start, end) offsets into a line's text. */
export type Range = [number, number];

const TOKEN = /\w+|\s+|[^\w\s]/g;
const MAX_TOKENS = 300;
const MIN_COMMON = 0.4;
/** The cost budget: a line pair longer than this (in characters, either side) or a hunk with more pairs than MAX_PAIRS is left unmarked. */
const MAX_CHARS = 1000;
const MAX_PAIRS = 400;

const fits = (tokens: string[]) => tokens.length > 0 && tokens.length <= MAX_TOKENS;
const tooLong = (old: string, now: string) => Math.max(old.length, now.length) > MAX_CHARS;
const tokensOf = (text: string): string[] => text.match(TOKEN) || [];

function lcsTable(left: string[], right: string[]): number[][] {
  const lcs: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array(right.length + 1).fill(0),
  );
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lcs[i][j] =
        left[i] === right[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  return lcs;
}

function commonTokens(left: string[], right: string[]) {
  const lcs = lcsTable(left, right);
  const keepLeft = new Array(left.length).fill(false);
  const keepRight = new Array(right.length).fill(false);
  let common = 0;
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    if (left[i] === right[j]) {
      keepLeft[i] = keepRight[j] = true;
      common += left[i].length;
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return { keepLeft, keepRight, common };
}

/** The ranges of `a` and of `b` that the other doesn't have (longest common subsequence of their tokens), or null for a pair to skip. */
export function wordDiff(
  oldText: string,
  newText: string,
  hideWhitespace = false,
): { del: Range[]; add: Range[] } | null {
  if (tooLong(oldText, newText)) {
    return null;
  }
  const left = tokensOf(oldText);
  const right = tokensOf(newText);
  if (!fits(left) || !fits(right)) {
    return null;
  }
  const { keepLeft, keepRight, common } = commonTokens(left, right);
  if (common < MIN_COMMON * Math.max(oldText.length, newText.length)) {
    return null;
  }
  return {
    del: rangesOf(left, keepLeft, hideWhitespace),
    add: rangesOf(right, keepRight, hideWhitespace),
  };
}

function rangesOf(tokens: string[], keep: boolean[], hideWhitespace: boolean): Range[] {
  const out: Range[] = [];
  let from = 0;
  tokens.forEach((token, i) => {
    const end = from + token.length;
    const skip = keep[i] || (hideWhitespace && !token.trim());
    if (!skip) {
      const last = out[out.length - 1];
      if (last && last[1] === from) {
        last[1] = end;
      } else {
        out.push([from, end]);
      }
    }
    from = end;
  });
  return out;
}

/** The marks of a hunk's lines: line index (in hunk.lines) to its changed ranges, for each paired removed and added line. */
export function hunkMarks(lines: readonly string[], hideWhitespace = false): Map<number, Range[]> {
  const marks = new Map<number, Range[]>();
  let dels: number[] = [];
  let adds: number[] = [];
  let pairs = 0;
  const flush = () => {
    for (let k = 0; k < Math.min(dels.length, adds.length) && pairs < MAX_PAIRS; k++) {
      pairs++;
      const diff = wordDiff(lines[dels[k]].slice(1), lines[adds[k]].slice(1), hideWhitespace);
      if (diff) {
        marks.set(dels[k], diff.del);
        marks.set(adds[k], diff.add);
      }
    }
    dels = [];
    adds = [];
  };
  lines.forEach((line, i) => {
    if (line[0] === '-') {
      if (adds.length) {
        flush();
      }
      dels.push(i);
    } else if (line[0] === '+') {
      adds.push(i);
    } else {
      flush();
    }
  });
  flush();
  return marks;
}

const ENTITY = /^&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i;

/** highlight.js's HTML for a line with `<mark class="ou-word">` around the text in `ranges` (offsets into the unescaped text). */
export function markHtml(html: string, ranges: readonly Range[]): string {
  let out = '';
  let pos = 0; // offset in the unescaped text
  let open = false;
  const close = () => {
    if (open) {
      out += '</mark>';
      open = false;
    }
  };
  for (let i = 0; i < html.length;) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i) + 1;
      close();
      out += html.slice(i, end);
      i = end;
      continue;
    }
    const entity = html[i] === '&' ? ENTITY.exec(html.slice(i, i + 12)) : null;
    const piece = entity ? entity[0] : html[i];
    const inRange = ranges.some(([start, end]) => pos >= start && pos < end);
    if (inRange && !open) {
      out += '<mark class="ou-word">';
      open = true;
    } else if (!inRange) {
      close();
    }
    out += piece;
    i += piece.length;
    pos += 1;
  }
  close();
  return out;
}

/** Plain text cut into its marked and unmarked pieces, for a line with no highlight.js HTML. */
export function markPieces(
  text: string,
  ranges: readonly Range[],
): { text: string; marked: boolean }[] {
  const out: { text: string; marked: boolean }[] = [];
  let from = 0;
  for (const [start, end] of ranges) {
    if (start > from) {
      out.push({ text: text.slice(from, start), marked: false });
    }
    out.push({ text: text.slice(start, end), marked: true });
    from = end;
  }
  if (from < text.length) {
    out.push({ text: text.slice(from), marked: false });
  }
  return out;
}
