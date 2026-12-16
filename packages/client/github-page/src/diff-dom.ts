/*
 * The diff-page adapter: finding files, lines, Viewed toggles and expand controls on the host page:
 * GitHub's /changes and /files, or the local page, whose diff view uses the
 * same DOM shapes as /changes. Read only: nothing here clicks anything.
 *
 * Selectors (checked against github.com 2026-10-20):
 *   /changes  file:   [role=region][id="diff-<sha256(path)>"], wrapped by a
 *                     one-child div inside [data-testid=progressive-diffs-list]
 *             line:   [data-line-anchor="diff-<sha>R<n>"] (L<n> for removed lines)
 *             viewed: header button[aria-pressed] whose text is "Viewed" (clicked only by Mark viewed)
 *             tree:   [role=tree] [role=treeitem], id = file or folder path
 *             expand: header button labelled "Expand file" (aria-labelledby) when collapsed;
 *                     hunk rows hold td.diff-hunk-cell and button[data-direction=up|down|all];
 *                     a context row's old line is only in data-diff-line-key (b:N-l:N-r:N);
 *                     "Expand all lines: <path>" (.js-expand-all-difflines-button) opens the file
 *   /files    file:   copilot-diff-entry[data-file-path] or .file[data-tagsearch-path]
 *             line:   #diff-<sha>R<n>
 *             viewed: input.js-reviewed-checkbox (clicked only by Mark viewed)
 *             tree:   file-tree li[data-tree-entry-type] with a[href="#diff-<sha>"]
 *             expand: .file-header .js-details-target "Toggle diff contents" [aria-expanded=false];
 *                     tr.js-expandable-line holds a.js-expand "Expand Up|Down|All"
 */
import type { FileBlock } from '@once-upon-a-diff/panel/host/diff-types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import {
  collapsedToggle,
  expandAllButton,
  isSafeToClick,
  labelOf,
  loadDiffButton,
  rowModel,
  viewedToggleIn,
  type Clickable,
} from './diff-controls.ts';
import { fileAtTop, fileBlocks, treeRows } from './diff-files.ts';

export { labelOf };

/** Is this element drawn (on the page and not display:none)? */
export const isDrawn = (element: Element | null | undefined): boolean =>
  !!element && element.getClientRects().length > 0;

/** The adapters, for one story's files. */
export function createHostPage({
  shaToPath,
  pathToSha,
  allPaths,
  hostId,
  panelId,
}: {
  shaToPath: Map<string, string>;
  pathToSha: Map<string, string>;
  allPaths: Set<string>;
  hostId: string;
  panelId: string;
}) {
  const blocks = () => fileBlocks(shaToPath, allPaths);
  const blockOf = (rel: string): FileBlock | undefined =>
    blocks().find((block) => block.rel === rel);
  const blocksByPath = (): Map<string, FileBlock> =>
    new Map(blocks().map((block) => [block.rel, block]));

  /** The cell for line `line` on `side` ('L' old, 'R' new) of a file, or null. */
  function lineCell(rel: string, side: Side, line: number): Element | null {
    const sha = pathToSha.get(rel);
    const id = `diff-${sha}${side}${line}`;
    // /changes puts the anchor of the line before a gap on its hunk row too, so that one doesn't count
    const cell =
      [...document.querySelectorAll(`[data-line-anchor="${id}"]`)].find(
        (candidate) => !candidate.closest('.diff-hunk-cell'),
      ) || document.getElementById(id);
    if (cell || side !== 'L') {
      return cell;
    }
    // /changes anchors an unchanged line by its new number only; its old one is in data-diff-line-key
    return document.querySelector(
      `table[data-diff-anchor="diff-${sha}"] .diff-line-number-neutral[data-diff-line-key*="-l:${line}-"]`,
    );
  }

  /**
   * true/false from the file header's Viewed toggle, null when the file isn't on the page,
   * or 'none' when it is but has no Viewed toggle (logged out, say). Never clicks it.
   */
  function isViewed(rel: string, known?: Map<string, FileBlock>): boolean | 'none' | null {
    const block = known ? known.get(rel) : blockOf(rel);
    if (!block) {
      return null;
    }
    const toggle = viewedToggleIn(block.el);
    if (!toggle) {
      return 'none';
    }
    return toggle.matches('input')
      ? (toggle as HTMLInputElement).checked
      : toggle.getAttribute('aria-pressed') === 'true';
  }

  /** The file the page's URL hash (#diff-<sha256 of its path>, maybe with a line after it) points at, or null. */
  function fileOfHash(): string | null {
    const match = /^#diff-([0-9a-f]{64})/.exec(location.hash);
    return (match && shaToPath.get(match[1])) || null;
  }

  /** Points the URL hash at a file, in place (no new history entry). */
  function hashToFile(rel: string) {
    location.replace('#diff-' + pathToSha.get(rel));
  }

  return {
    isDrawn,
    labelOf,
    fileBlocks: blocks,
    blockOf,
    blocksByPath,
    lineCell,
    viewedToggleIn,
    isViewed,
    isSafeToClick: (el: Clickable | null | undefined): el is Clickable => isSafeToClick(el, hostId),
    collapsedToggle: (el: Element) => collapsedToggle(el, hostId),
    loadDiffButton: (el: Element) => loadDiffButton(el, hostId),
    expandAllButton: (el: Element) => expandAllButton(el, hostId),
    rowModel: (row: Element, sha: string, side: Side) => rowModel(row, sha, side, hostId),
    treeRows: () => treeRows(shaToPath, allPaths, panelId),
    fileAtTop: () => fileAtTop(blocks()),
    fileOfHash,
    hashToFile,
  };
}

export type HostPage = ReturnType<typeof createHostPage>;
