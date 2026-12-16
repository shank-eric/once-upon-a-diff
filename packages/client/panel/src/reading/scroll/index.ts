/*
 * Jumping to a file or lines from a link in the panel: open the file if it's
 * collapsed (expand.js), scroll it under GitHub's header, and highlight it
 * for a few seconds. GitHub renders files as a long jump passes them, which
 * moves the target, so the scroll is settled again for ≈2s.
 */
import { baseName } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../../host/context.ts';
import { createFlash, scrollWindowTo } from './flash.ts';
import { createLineScroller } from './line.ts';
import { createSettler } from './settle.ts';
import type { LineRef } from '@once-upon-a-diff/terms/line-refs';

// a file not on the page counts as ready: there is nothing to open
function ready(page: PanelContext['page'], rel: string, line?: LineRef | null): boolean {
  const block = page.blockOf(rel);
  return (
    !block ||
    (!page.collapsedToggle(block.el) &&
      !page.loadDiffButton(block.el) &&
      (!line || page.isDrawn(page.lineCell(rel, line.side, line.start))))
  );
}

export function createScroller(context: PanelContext) {
  const { opts, page, shell } = context;
  const { message } = shell;

  const flash = createFlash();
  const settler = createSettler(flash);

  function scrollToFile(rel: string, quiet?: boolean): boolean {
    const block = page.blockOf(rel);
    if (!block) {
      if (!quiet) {
        message(`${rel} isn't loaded on the page yet. Scroll the diff and try again.`);
      }
      return false;
    }
    scrollWindowTo(block.el);
    if (!quiet) {
      flash.flash(() => {
        const current = page.blockOf(rel);
        return current ? [current.el] : [];
      });
    }
    settler.settle(() => {
      const current = page.blockOf(rel);
      return current && current.el;
    });
    return true;
  }

  const { scrollToLine } = createLineScroller(context, flash, settler, scrollToFile);

  async function openFirst(rel: string, line?: LineRef | null): Promise<boolean> {
    message(`Opening ${baseName(rel)}${line ? ` at line ${line.start}` : ''}…`);
    scrollToFile(rel, true);
    const token = context.expander.token + 1; // expandTo takes this one
    await context.expander.expandTo(rel, line ? line.side : null, line ? line.start : null);
    if (token !== context.expander.token || !shell.host.isConnected) {
      return false;
    }
    message('');
    return true;
  }

  /**
   * A click on a file or line link in the panel: open the file if it's collapsed (or
   * not drawn until asked) and the hunks around the line, then scroll and highlight.
   * Only this expands anything, never a step change or a page change on its own.
   */
  async function jumpTo(rel: string, line?: LineRef | null): Promise<void> {
    if (opts.reveal) {
      if (line) {
        opts.reveal(rel, line.side, line.start, line.end);
      } else {
        opts.reveal(rel);
      }
    }
    if (!ready(page, rel, line) && !(await openFirst(rel, line))) {
      return; // a newer click took over, or the panel closed
    }
    if (line) {
      scrollToLine(rel, line.side, line.start, line.end);
    } else {
      scrollToFile(rel);
    }
  }

  function destroy() {
    flash.destroy();
    settler.destroy();
  }

  return { jumpTo, scrollToFile, scrollToLine, destroy };
}
