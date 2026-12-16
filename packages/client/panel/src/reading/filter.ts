/*
 * The chapter filter: hides other chapters' files (and their file-tree rows)
 * with display:none, says how many of the chapter's files are on the page,
 * and keeps that true while GitHub loads and re-renders diffs. A #diff-<sha>
 * jump to a file outside the chapter steps on to the next file in it.
 */
import { html } from '/assets/preact.mjs';
import { baseName, capitalize } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../host/context.ts';
import type { Chapter } from '@once-upon-a-diff/contracts/types';

/**
 * A file outside the chapter also gets the standard `hidden` attribute on
 * its block and on the elements other tools look for (Refined GitHub's
 * alt-click "mark all viewed" skips only `[class*=diffTargetable]:not([hidden])`).
 * We only ever remove a `hidden` we added (data-ou-hid marks it).
 */
const TARGETS =
  '[role="region"][id^="diff-"], [class*="diffTargetable"], .js-file, copilot-diff-entry';
const DEBOUNCE_MS = 150;

function setHidden(el: Element, hide: boolean): void {
  if (hide && !el.hasAttribute('data-ou-hidden')) {
    el.setAttribute('data-ou-hidden', '');
  }
  if (!hide && el.hasAttribute('data-ou-hidden')) {
    el.removeAttribute('data-ou-hidden');
  }
}

function hideBlock(el: Element, hide: boolean): void {
  setHidden(el, hide);
  const targets = [el, ...el.querySelectorAll(TARGETS)].filter(
    (target, index) => index === 0 || target.matches(TARGETS),
  );
  for (const target of targets) {
    if (hide && !target.hasAttribute('hidden')) {
      target.setAttribute('hidden', '');
      target.setAttribute('data-ou-hid', '');
    }
    if (!hide && target.hasAttribute('data-ou-hid')) {
      target.removeAttribute('hidden');
      target.removeAttribute('data-ou-hid');
    }
  }
}

/** Takes every mark the panel put on the page off again. */
function unhideAll() {
  for (const el of document.querySelectorAll('[data-ou-hidden], [data-ou-flash]')) {
    el.removeAttribute('data-ou-hidden');
    el.removeAttribute('data-ou-flash');
  }
  for (const el of document.querySelectorAll('[data-ou-hid]')) {
    el.removeAttribute('hidden');
    el.removeAttribute('data-ou-hid');
  }
}

// Changes inside a diff line (Refined GitHub's show-whitespace and linkify-code wrap text in spans as you scroll) can't add or remove a file, so they don't count.
const insideLine = (node: Node) => {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return !!(el && el.closest('td, .diff-text-inner, .blob-code-inner'));
};

/** What the page showed of the chapter's files: how many blocks it found, how many of the chapter's showed, and which were not loaded yet. */
type Seen = { found: number; shown: number; missing: string[] };

/** Shows the chapter's files and hides the rest on GitHub's page (blocks and tree rows); what it found of the chapter's files. */
function hideOutsideChapter(context: PanelContext, wanted: Set<string>, showAll: boolean): Seen {
  const { page } = context;
  const blocks = page.fileBlocks();
  const onPage = new Set();
  for (const { rel, el } of blocks) {
    onPage.add(rel);
    hideBlock(el, !showAll && !wanted.has(rel));
  }
  const rows = page.treeRows();
  const fileRows = rows.filter((row) => row.rel);
  for (const row of fileRows) {
    setHidden(row.el, !showAll && !wanted.has(row.rel as string));
  }
  // folders: keep one if a chapter file lives under it or any of its rows is still showing
  for (const row of rows.filter((candidate) => !candidate.rel)) {
    const under = row.dir && [...wanted].some((path) => path.startsWith(row.dir + '/'));
    const visibleChild = fileRows.some(
      (fileRow) => row.el.contains(fileRow.el) && !fileRow.el.hasAttribute('data-ou-hidden'),
    );
    setHidden(row.el, !showAll && !under && !visibleChild);
  }
  return {
    found: blocks.length,
    shown: [...wanted].filter((path) => onPage.has(path)).length,
    missing: [...wanted].filter((path) => !onPage.has(path)),
  };
}

function nextWantedIndex(
  blocks: { rel: string }[],
  wanted: Set<string>,
  index: number,
  direction: 1 | -1,
): number {
  for (let i = index + direction; i >= 0 && i < blocks.length; i += direction) {
    if (wanted.has(blocks[i].rel)) {
      return i;
    }
  }
  return -1;
}

function hashJump(context: PanelContext, lastHashIndex: number): number {
  const { state, page, story, shell } = context;
  const rel = page.fileOfHash();
  if (!rel) {
    return lastHashIndex;
  }
  const blocks = page.fileBlocks();
  const index = blocks.findIndex((block) => block.rel === rel);
  const wanted = context.inChapter();
  if (state.all || state.n === 0 || wanted.has(rel) || index < 0) {
    return index;
  }
  const next = nextWantedIndex(blocks, wanted, index, index >= lastHashIndex ? 1 : -1);
  if (next >= 0) {
    page.hashToFile(blocks[next].rel);
    return next;
  }
  const where = story.chaptersOf(rel);
  shell.message(
    `${baseName(rel)} isn't in this chapter${where.length ? ` (it's in ${where.map(story.chapterName).join(', ')})` : ''}, and there's no chapter file past it.`,
  );
  return lastHashIndex;
}

/** The note under the toolbar: how many files show, and Show all files. */
function filterNote(context: PanelContext, seen: Seen, toggle: () => void) {
  const { story, state } = context;
  const data = story.data;
  const total = data.files.length;
  if (state.n === 0) {
    return html`<span>Overview: all <b>${total}</b> files, ${data.chapters.length} chapters</span>`;
  }
  const count = (context.chapter() as Chapter).files.length;
  const here = story.chapterName(state.n);
  if (state.all) {
    return html`<span>Showing all <b>${total}</b> files. ${capitalize(here)}'s ${count} are listed below.</span>${' '}<button class="ou-all" aria-pressed="true" onClick=${toggle}>Chapter files only</button>`;
  }
  const extra =
    seen.missing.length > 0
      ? html` <span title=${seen.missing.join('\n')}>(${seen.missing.length} not loaded on the page yet)</span>`
      : null;
  return html`<span>Showing <b>${count}</b> of <b>${total}</b> files, ${here}${extra}</span>${' '}<button class="ou-all" aria-pressed="false" onClick=${toggle}>Show all files</button>`;
}

/** True when every change was in our own panel, or inside a diff line. */
const allOurs = (host: HTMLElement, mutations: MutationRecord[]) =>
  mutations.every(
    (mutation) =>
      mutation.target === host ||
      host.contains(mutation.target) ||
      (mutation.type === 'childList' && insideLine(mutation.target)),
  );

const NOTHING_SEEN: Seen = { found: 0, shown: 0, missing: [] };

export function createFilter(context: PanelContext) {
  const { state, opts, shell } = context;
  let seen = NOTHING_SEEN;

  /** Shows the chapter's files and hides the rest (all of them show on the Overview or with Show all files). */
  function apply() {
    const wanted = context.inChapter();
    const showAll = state.all || state.n === 0;
    seen = hideOutsideChapter(context, wanted, showAll);
    shell.redraw(); // the note, and the file rows' missing marks
    context.viewed.render();
    context.working.dimPage(); // GitHub re-renders blocks as you scroll
    if (opts.onFilter) {
      opts.onFilter({ n: state.n, all: showAll });
    }
  }

  /** The note under the toolbar: how many files show, and Show all files. */
  const noteView = () =>
    filterNote(context, seen, () => {
      context.count('panel.filter.toggle');
      state.all = !state.all;
      context.saveState();
      apply();
    });

  // GitHub loads and re-renders diffs as you scroll, and flips aria-pressed when
  // the reviewer ticks Viewed, so re-filter and refresh the check marks after changes.
  let pending: ReturnType<typeof setTimeout> | 0 = 0;
  const observer = new MutationObserver((mutations) => {
    if (!allOurs(shell.host, mutations) && !pending) {
      pending = setTimeout(() => {
        pending = 0;
        apply();
        if (context.drafts.waitingOnPage()) {
          context.drafts.render();
        }
      }, DEBOUNCE_MS);
    }
  });
  function watch() {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed'],
    });
  }

  // ---------- a hash jump to a file outside the chapter
  // Refined GitHub's j/k and "jump to first unviewed file" set the hash to the
  // next file in page order without checking it's visible. Step on, in the same
  // direction, to the next file that is in the chapter.
  let lastHashIndex = -1;
  const onHashChange = () => {
    lastHashIndex = hashJump(context, lastHashIndex);
  };
  window.addEventListener('hashchange', onHashChange);

  function destroy() {
    observer.disconnect();
    clearTimeout(pending);
    window.removeEventListener('hashchange', onHashChange);
  }

  return {
    apply,
    noteView,
    watch,
    unhideAll,
    destroy,
    get seen() {
      return seen;
    },
  };
}

export type Filter = ReturnType<typeof createFilter>;
