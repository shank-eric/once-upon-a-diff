import { Html, escapeHtml, raw } from '@once-upon-a-diff/terms/html';
import { inlineHtml, type MarkdownLink } from './inline.ts';
import { FENCE, HEADING, LIST_ITEM, QUOTE, fencedLines, listGoesOn, quotedLines } from './lines.ts';
import { TABLE_MAX_CELLS, TABLE_MAX_ROWS, tableEnd, tableHeaderAt, tableHtml } from './table.ts';

export type { MarkdownLink } from './inline.ts';

/*
 * A tiny markdown renderer for a story's or an answer's text: escape first, then a block
 * pass (code fences, quotes, headings, lists, tables, paragraphs) and an inline pass
 * (code, bold, italics, links: http(s) or relative only, built with html``
 * so the href is escaped once, and never one with a code span inside its URL).
 * A host that has links of its own (the panel's jump links to the PR's files) passes `link`, which is asked about each
 * `[text](url)` first. It works on strings, so html``
 * isn't used inside; what it returns is raw() markup for html`` to take.
 */

type ListFrame = { type: 'ol' | 'ul'; indent: number };

type Block = {
  lines: string[];
  html: string;
  paragraph: string[];
  lists: ListFrame[] | null;
  notTableUntil: number;
  /** `budget` is made by each top-level call and handed down to a quote's body, so one render has one count. */
  budget: { cells: number };
  inline: (text: string) => Html;
  render: (source: string, budget: { cells: number }) => Html;
};

function flushParagraph(block: Block): void {
  if (block.paragraph.length) {
    block.html += `<p>${block.inline(block.paragraph.join(' '))}</p>`;
  }
  block.paragraph = [];
}

function closeLists(block: Block, toIndent = -1): void {
  const { lists } = block;
  while (lists && lists.length && lists[lists.length - 1].indent > toIndent) {
    block.html += `</li></${lists.pop()!.type}>`;
  }
  if (lists && !lists.length) {
    block.lists = null;
  }
}

function endOpen(block: Block): void {
  flushParagraph(block);
  closeLists(block);
}

/** A list item: a new item of the list at its indent, or the start of a list (a sibling of another type ends that list first). */
function addListItem(block: Block, item: RegExpExecArray): void {
  flushParagraph(block);
  const indent = item[1].length;
  const type = /\d/.test(item[2]) ? 'ol' : 'ul';
  closeLists(block, indent);
  const lists = (block.lists ??= []);
  const top = lists[lists.length - 1];
  if (top && top.indent === indent && top.type === type) {
    block.html += '</li><li>';
  } else {
    if (top && top.indent === indent) {
      block.html += `</li></${lists.pop()!.type}>`;
    }
    block.html += `<${type}><li>`;
    lists.push({ type, indent });
  }
  block.html += block.inline(item[3]);
}

/** Each block step answers the index of the last line it took, or null when line `i` is not its kind of block. */
type BlockStep = (block: Block, i: number) => number | null;

const fenceStep: BlockStep = (block, i) => {
  if (!FENCE.test(block.lines[i])) {
    return null;
  }
  endOpen(block);
  const fence = fencedLines(block.lines, i);
  block.html += `<pre><code>${escapeHtml(fence.body.join('\n'))}</code></pre>`;
  return fence.end;
};

const quoteStep: BlockStep = (block, i) => {
  if (!QUOTE.test(block.lines[i])) {
    return null;
  }
  endOpen(block);
  const quote = quotedLines(block.lines, i);
  block.html += `<blockquote>${block.render(quote.body.join('\n'), block.budget)}</blockquote>`;
  return quote.end;
};

const tableStep: BlockStep = (block, i) => {
  const aligns = tableHeaderAt(block.lines, i, block.notTableUntil);
  if (!aligns) {
    return null;
  }
  const next = tableEnd(block.lines, i);
  const cells = aligns.length * (next - i - 1);
  const tooBig = next - (i + 2) > TABLE_MAX_ROWS || block.budget.cells + cells > TABLE_MAX_CELLS;
  if (tooBig) {
    // the whole run is text: its body ends at the same line for every header inside it, so it is scanned once
    block.notTableUntil = next;
    return null;
  }
  block.budget.cells += cells;
  endOpen(block);
  block.html += tableHtml(
    aligns,
    [block.lines[i], ...block.lines.slice(i + 2, next)],
    block.inline,
  );
  return next - 1;
};

const headingStep: BlockStep = (block, i) => {
  const heading = HEADING.exec(block.lines[i]);
  if (!heading) {
    return null;
  }
  endOpen(block);
  block.html += `<h${heading[1].length}>${block.inline(heading[2])}</h${heading[1].length}>`;
  return i;
};

const listItemStep: BlockStep = (block, i) => {
  const item = LIST_ITEM.exec(block.lines[i]);
  if (!item) {
    return null;
  }
  addListItem(block, item);
  return i;
};

const textStep: BlockStep = (block, i) => {
  const line = block.lines[i];
  if (!line.trim()) {
    flushParagraph(block);
    if (block.lists && !listGoesOn(block.lines[i + 1] || '')) {
      closeLists(block);
    }
  } else if (block.lists) {
    block.html += ' ' + block.inline(line.trim());
  } else {
    block.paragraph.push(line.trim());
  }
  return i;
};

const BLOCK_STEPS: BlockStep[] = [
  fenceStep,
  quoteStep,
  tableStep,
  headingStep,
  listItemStep,
  textStep,
];

export function createMarkdown({ link: hostLink }: { link?: MarkdownLink } = {}) {
  const inline = (source: string): Html => inlineHtml(source, hostLink);

  function render(source: string | null | undefined, budget: { cells: number }): Html {
    const block: Block = {
      lines: String(source || '')
        .replace(/\r/g, '')
        .split('\n'),
      html: '',
      paragraph: [],
      lists: null,
      notTableUntil: 0,
      budget,
      inline,
      render,
    };
    for (let i = 0; i < block.lines.length; i++) {
      for (const step of BLOCK_STEPS) {
        const last = step(block, i);
        if (last !== null) {
          i = last;
          break;
        }
      }
    }
    endOpen(block);
    return raw(block.html);
  }

  return {
    inline,
    markdown: (source: string | null | undefined): Html => render(source, { cells: 0 }),
  };
}
