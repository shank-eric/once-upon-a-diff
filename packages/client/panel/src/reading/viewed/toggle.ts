/*
 * The one place the panel clicks a Viewed toggle. Nothing ticks Viewed on its own, on a step change, in bulk or for any other file.
 */
import { baseName } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../../host/context.ts';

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
