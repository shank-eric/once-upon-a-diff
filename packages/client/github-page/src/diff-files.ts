import type { FileBlock, TreeRow } from '@once-upon-a-diff/panel/host/diff-types';

const TOP_Y = 140;

/** Climb through one-child wrappers, so the gap GitHub leaves between files goes too. */
function outerWrapper(element: Element): Element {
  let wrapper = element;
  for (
    let depth = 0;
    depth < 3 &&
    wrapper.parentElement &&
    wrapper.parentElement.children.length === 1 &&
    wrapper.parentElement !== document.body;
    depth++
  ) {
    wrapper = wrapper.parentElement;
  }
  return wrapper;
}

/** The page's file blocks: [{rel, el}], el being what gets hidden. */
export function fileBlocks(shaToPath: Map<string, string>, allPaths: Set<string>): FileBlock[] {
  const found = new Map<Element, string>();
  const add = (rel: string | null | undefined, el: Element | null) => {
    if (rel && el && allPaths.has(rel) && !found.has(el)) {
      found.set(el, rel);
    }
  };
  for (const el of document.querySelectorAll('[id^="diff-"]')) {
    const rel = shaToPath.get(el.id.slice(5));
    if (rel) {
      add(rel, el.closest('copilot-diff-entry') || outerWrapper(el));
    }
  }
  for (const el of document.querySelectorAll(
    'copilot-diff-entry[data-file-path], .file[data-tagsearch-path], .js-file[data-tagsearch-path]',
  )) {
    add(
      el.getAttribute('data-file-path') || el.getAttribute('data-tagsearch-path'),
      el.closest('copilot-diff-entry') || el,
    );
  }
  return [...found].map(([el, rel]) => ({ rel, el }));
}

function reactTreeRows(allPaths: Set<string>, panelId: string): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const el of document.querySelectorAll('[role="tree"] [role="treeitem"]')) {
    if (el.closest('#' + panelId)) {
      continue;
    }
    const id = el.id || '';
    if (allPaths.has(id)) {
      rows.push({ rel: id, el });
    } else if (el.hasAttribute('aria-expanded')) {
      rows.push({ dir: id, el });
    }
  }
  return rows;
}

function classicTreeRows(shaToPath: Map<string, string>): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const el of document.querySelectorAll('file-tree li[data-tree-entry-type], .js-tree-node')) {
    const link = el.querySelector(
      ':scope > a[href*="#diff-"], :scope > .ActionList-content[href*="#diff-"]',
    );
    const type = el.getAttribute('data-tree-entry-type');
    const isFolder = type === 'directory' || type === 'root';
    if (link && !isFolder) {
      rows.push({
        rel: shaToPath.get((link.getAttribute('href') as string).split('#diff-')[1]),
        el,
      });
    } else if (isFolder) {
      rows.push({ dir: null, el });
    }
  }
  return rows;
}

/** File-tree rows: [{rel|dir, el}]. */
export function treeRows(
  shaToPath: Map<string, string>,
  allPaths: Set<string>,
  panelId: string,
): TreeRow[] {
  return [...reactTreeRows(allPaths, panelId), ...classicTreeRows(shaToPath)];
}

const rectOfShown = (el: Element): DOMRect | null => {
  if (el.hasAttribute('data-ou-hidden')) {
    return null;
  }
  const rect = el.getBoundingClientRect();
  return rect.height ? rect : null;
};

const isNextDown = (rect: DOMRect, best: { top: number } | null) =>
  rect.top > TOP_Y && (!best || rect.top < best.top);

/** The file at the top of the screen (under GitHub's sticky header), else the next one down that shows. */
export function fileAtTop(blocks: FileBlock[]): string | null {
  let best: { rel: string; top: number } | null = null;
  for (const { rel, el } of blocks) {
    const rect = rectOfShown(el);
    if (!rect) {
      continue;
    }
    if (rect.top <= TOP_Y && rect.bottom > TOP_Y) {
      return rel;
    }
    if (isNextDown(rect, best)) {
      best = { rel, top: rect.top };
    }
  }
  return best && best.top < window.innerHeight ? best.rel : null;
}
