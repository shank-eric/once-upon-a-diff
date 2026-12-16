import {
  expandDirOf,
  type ExpandDir,
  type ExpandRow,
} from '@once-upon-a-diff/panel/host/diff-types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';

/** A page control the panel may click. */
export type Clickable = HTMLElement;

const LINE_ID = /^diff-([0-9a-f]{64})([LR])(\d+)$/;

/** A control's accessible name: aria-label, the text of its aria-labelledby elements, or its title. */
export function labelOf(element: Element): string {
  const ids = (element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  const labelledBy = ids
    .map((id) => {
      const labelElement = document.getElementById(id);
      return labelElement ? labelElement.textContent : '';
    })
    .join(' ')
    .trim();
  return (
    element.getAttribute('aria-label') ||
    labelledBy ||
    element.getAttribute('title') ||
    ''
  ).trim();
}

/** A file block's own Viewed toggle: /changes' (and the local page's) header button, or classic /files' checkbox. */
export const viewedToggleIn = (el: Element): HTMLButtonElement | HTMLInputElement | null =>
  [...el.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((button) =>
    /^\s*viewed\s*$/i.test(button.textContent),
  ) ||
  el.querySelector<HTMLInputElement>('input.js-reviewed-checkbox') ||
  null;

/** Never a Viewed toggle, a checkbox or anything that submits: those aren't ours to click. */
export const isSafeToClick = (el: Clickable | null | undefined, hostId: string): el is Clickable =>
  !!el &&
  el.isConnected &&
  !el.hasAttribute('aria-pressed') &&
  !el.matches('input, [type="submit"], .js-reviewed-toggle, .js-reviewed-checkbox') &&
  !el.closest('#' + hostId);

/** The file's own expand toggle while it's collapsed, else null. */
export function collapsedToggle(el: Element, hostId: string): Clickable | null {
  // /changes
  for (const button of el.querySelectorAll('button')) {
    if (/^expand file$/i.test(labelOf(button)) && isSafeToClick(button, hostId)) {
      return button;
    }
  }
  // /files
  for (const button of el.querySelectorAll<HTMLElement>(
    '.file-header .js-details-target[aria-expanded="false"]',
  )) {
    if (/toggle diff contents/i.test(labelOf(button)) && isSafeToClick(button, hostId)) {
      return button;
    }
  }
  return null;
}

/** "Load diff", on a large or generated file GitHub doesn't draw until asked. */
export const loadDiffButton = (el: Element, hostId: string): Clickable | null =>
  [...el.querySelectorAll('button')].find(
    (button) => /^\s*load diff\s*$/i.test(button.textContent) && isSafeToClick(button, hostId),
  ) || null;

/** /changes' "Expand all lines: <path>" header button, which draws the whole file. */
export const expandAllButton = (el: Element, hostId: string): Clickable | null =>
  [...el.querySelectorAll('button')].find(
    (button) =>
      (button.classList.contains('js-expand-all-difflines-button') ||
        /^expand all lines\b/i.test(labelOf(button))) &&
      isSafeToClick(button, hostId),
  ) || null;

const isHunkRow = (row: Element, controls: HTMLElement[]) =>
  controls.length > 0 ||
  row.matches('.js-expandable-line') ||
  !!row.querySelector('.diff-hunk-cell, .blob-code-hunk');

function expandRow(controls: HTMLElement[], hostId: string): ExpandRow {
  const byDirection: Partial<Record<ExpandDir, Clickable>> = {};
  for (const control of controls) {
    const direction = expandDirOf(control.getAttribute('data-direction'), labelOf(control));
    if (direction && !byDirection[direction] && isSafeToClick(control, hostId)) {
      byDirection[direction] = control;
    }
  }
  return { gap: Object.keys(byDirection) as ExpandDir[], controls: byDirection };
}

function lineNumberOf(row: Element, sha: string, side: Side): number | null {
  for (const cell of row.querySelectorAll('[data-line-anchor], td[id^="diff-"]')) {
    const match = LINE_ID.exec(cell.getAttribute('data-line-anchor') || cell.id);
    if (match && match[1] === sha && match[2] === side) {
      return +match[3];
    }
  }
  if (side !== 'L') {
    return null;
  }
  const keyCell = row.querySelector('.diff-line-number-neutral[data-diff-line-key]');
  const match =
    keyCell && /(?:^|-)l:(\d+)(?:-|$)/.exec(keyCell.getAttribute('data-diff-line-key') as string);
  return match ? +match[1] : null;
}

/** One row of a file's table, for expandStep: {gap, controls} for a hunk row, else {n} on that side. */
export function rowModel(row: Element, sha: string, side: Side, hostId: string): ExpandRow {
  const controls = [...row.querySelectorAll<HTMLElement>('button[data-direction], .js-expand')];
  return isHunkRow(row, controls)
    ? expandRow(controls, hostId)
    : { n: lineNumberOf(row, sha, side) };
}
