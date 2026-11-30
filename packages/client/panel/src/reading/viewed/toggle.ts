/*
 * The one place the panel clicks a Viewed toggle. Nothing ticks Viewed on its own, on a step change, in bulk or for any other file.
 */
import { baseName } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../../host/context.ts';

/**
 * The one place the panel clicks a Viewed toggle: the reviewer clicked this file's Mark viewed button (or its
 * "Viewed ✓", to untick it). It clicks that file's own toggle once, as if the reviewer had, and GitHub (or the
 * local page) does the rest, collapse included. Nothing else calls it: no step change, redraw or batch.
 */
export function toggleViewed(context: PanelContext, rel: string, recheck: () => void) {
  const { page, shell } = context;
  const block = page.blockOf(rel);
  const viewedToggle = block && page.viewedToggleIn(block.el);
  if (!viewedToggle) {
    shell.message(
      block
        ? `${baseName(rel)} has no Viewed checkbox on this page.`
        : `${baseName(rel)} isn't loaded on the page yet. Scrolling to it: click Mark viewed again once it shows.`,
    );
    if (!block) {
      context.scroll.jumpTo(rel);
    }
    return;
  }
  if (viewedToggle.disabled) {
    shell.message(`${context.hostName} isn't letting ${baseName(rel)} be marked viewed right now.`);
    return;
  }
  viewedToggle.click();
  recheck();
}
