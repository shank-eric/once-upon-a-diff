/*
 * Scroll a line range into view and highlight it.
 */
import { baseName } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../host/context.ts';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { Flash } from './scroll-flash.ts';
import { scrollWindowTo } from './scroll-flash.ts';
import type { Settler } from './scroll-settle.ts';

export function createLineScroller(
  context: PanelContext,
  flash: Flash,
  settler: Settler,
  scrollToFile: (rel: string, quiet?: boolean) => boolean,
) {
  const { story, opts, page, shell } = context;
  const { message } = shell;
  const host = context.hostName;

  /** The drawn line nearest `line` on this file's side, when the page doesn't have that one. */
  function nearestDrawnLine(rel: string, side: Side, line: number) {
    const prefix = `diff-${story.pathToSha.get(rel)}${side}`;
    return [...document.querySelectorAll(`[data-line-anchor^="${prefix}"]`)]
      .filter((cell) => !cell.closest('.diff-hunk-cell') && page.isDrawn(cell))
      .map((cell) => ({
        cell,
        line: +(cell.getAttribute('data-line-anchor') as string).slice(prefix.length),
      }))
      .filter((candidate) => candidate.line > 0)
      .sort((first, second) => Math.abs(first.line - line) - Math.abs(second.line - line))[0];
  }

  /** Scroll a line range into view and highlight it. jumpTo expands the file and hunks first. */
  function scrollToLine(rel: string, side: Side, startLine: number, endLine?: number): boolean {
    if (opts.reveal) {
      opts.reveal(rel, side, startLine, endLine || startLine);
    }
    let target = page.lineCell(rel, side, startLine);
    if (!page.isDrawn(target)) {
      target = null;
    }
    let note = '';
    let atLine = startLine;
    if (!target) {
      const near = nearestDrawnLine(rel, side, startLine);
      if (near) {
        target = near.cell;
        atLine = near.line;
        note = `Line ${startLine} isn't in the diff ${host} can show, so this is the nearest line, ${near.line}.`;
      }
    }
    if (!target) {
      scrollToFile(rel, true);
      message(
        `Line ${startLine} of ${baseName(rel)} isn't on the page, and the file wouldn't open. Scroll to it, open it in ${host}, then click again.`,
      );
      return false;
    }
    const rowOf = (cell: Element) => cell.closest('tr') || cell;
    const rowsNow = () => {
      const rows: Element[] = [];
      const last = Math.max(startLine, endLine || startLine);
      for (let line = startLine; line <= last && line < startLine + 400; line++) {
        const cell = page.lineCell(rel, side, line);
        if (cell && !rows.includes(rowOf(cell))) {
          rows.push(rowOf(cell));
        }
      }
      if (!rows.length) {
        const cell = page.lineCell(rel, side, atLine);
        if (cell) {
          rows.push(rowOf(cell));
        }
      }
      return rows;
    };
    scrollWindowTo(rowOf(target), 0.25);
    flash.flash(rowsNow);
    settler.settle(() => {
      const cell = page.lineCell(rel, side, atLine);
      return cell && rowOf(cell);
    }, 0.25);
    message(note);
    return true;
  }

  return { scrollToLine };
}
