/*
 * Syntax highlighting for the local page's diff. Each hunk's old side
 * (context and removed lines) and new side (context and added lines) is
 * highlighted as one piece of code, so a token that runs over several lines
 * (a template string, a block comment) is coloured right. The result is then
 * cut back into lines, closing the open spans at each line end and opening
 * them again on the next line.
 *
 * Big files are left plain, so a huge diff stays quick. No DOM here, so node
 * can test it.
 */
import { langOf } from './languages.ts';

export { langOf, langOfShebang } from './languages.ts';

/** What the page uses of highlight.js. */
export interface Highlighter {
  getLanguage(name: string): unknown;
  highlight(
    code: string,
    options: { language: string; ignoreIllegals?: boolean },
  ): { value: string };
}

export const LIMITS = { fileLines: 3000, lineLength: 1000, pageLines: 20000 };

/** The file's first line when a hunk shows it (on the new side, else the old side for a deleted file), or null. */
function firstLineOf(
  hunks: { newStart?: number; oldStart?: number; lines: string[] }[],
): string | null {
  const top =
    hunks.find((hunk) => hunk.newStart === 1) || hunks.find((hunk) => hunk.oldStart === 1);
  if (!top) {
    return null;
  }
  const side = top.newStart === 1 ? '+ ' : '- ';
  const line = top.lines.find((one) => side.includes(one[0]));
  return line === undefined ? null : line.slice(1);
}

/** Cuts highlighted HTML (text plus <span class="…"> and </span> only) into lines, each with balanced spans. */
export function splitHtmlLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let cur = '';
  let last = 0;
  const pattern = /(<span class="[^"]*">)|(<\/span>)|(\n)/g;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    cur += html.slice(last, match.index);
    last = pattern.lastIndex;
    if (match[1]) {
      open.push(match[1]);
      cur += match[1];
    } else if (match[2]) {
      open.pop();
      cur += match[2];
    } else {
      lines.push(cur + '</span>'.repeat(open.length));
      cur = open.join('');
    }
  }
  lines.push(cur + html.slice(last));
  return lines;
}

/**
 * One hunk: the highlighted HTML for each of hunk.lines (same index), or null for a line it doesn't cover
 * (the "\ No newline at end of file" marker). Context lines take the new side's colouring. highlight returns
 * escaped, highlighted HTML.
 */
export function hunkHtml(
  hunk: { lines: string[] },
  highlight: (code: string) => string,
): (string | null)[] {
  const sides = {
    old: { idx: [] as number[], text: [] as string[] },
    new: { idx: [] as number[], text: [] as string[] },
  };
  hunk.lines.forEach((line, i) => {
    const sign = line[0];
    if (sign === ' ' || sign === '-') {
      sides.old.idx.push(i);
      sides.old.text.push(line.slice(1));
    }
    if (sign === ' ' || sign === '+') {
      sides.new.idx.push(i);
      sides.new.text.push(line.slice(1));
    }
  });
  const out: (string | null)[] = new Array(hunk.lines.length).fill(null);
  for (const key of ['new', 'old'] as const) {
    const sideLines = sides[key];
    if (!sideLines.idx.length) {
      continue;
    }
    const html = splitHtmlLines(highlight(sideLines.text.join('\n')));
    sideLines.idx.forEach((i, k) => {
      if (out[i] === null) {
        out[i] = html[k] ?? null;
      }
    });
  }
  return out;
}

/**
 * A file's hunks highlighted: an array (one per hunk) of arrays (one per line), or null to draw it plain:
 * no known language, too big, a very long (minified) line, or highlight.js not loaded.
 */
export function highlightFile(
  file: { rel: string; hunks: { newStart?: number; oldStart?: number; lines: string[] }[] },
  hljs: Highlighter | null,
): (string | null)[][] | null {
  const lang = langOf(file.rel, firstLineOf(file.hunks));
  if (!hljs || !lang || !hljs.getLanguage(lang)) {
    return null;
  }
  let count = 0;
  for (const hunk of file.hunks) {
    count += hunk.lines.length;
    if (count > LIMITS.fileLines || hunk.lines.some((line) => line.length > LIMITS.lineLength)) {
      return null;
    }
  }
  try {
    return file.hunks.map((hunk) =>
      hunkHtml(
        hunk,
        (code) => hljs.highlight(code, { language: lang, ignoreIllegals: true }).value,
      ),
    );
  } catch {
    return null;
  }
}
