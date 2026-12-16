/*
 * The Files changed page's story tag by the title, whenever the panel isn't showing, and the notice when no session is listening.
 */
import { extensionAlive } from '../../bridge.ts';
import { titleElement } from '../../pr-tags.ts';
import { panelOnPage, prOfLocation, TAG_ATTR, type FilesChangedPage } from './page.ts';

const isTagShown = (page: FilesChangedPage) =>
  extensionAlive() &&
  !!page.current &&
  !!prOfLocation() &&
  !!page.tags.resultOf(page.current.pr) &&
  !(page.current.overlay && panelOnPage());

/** The tag by the title whenever the panel isn't showing, and the notice when no session is listening. */
export function refreshTag(page: FilesChangedPage) {
  const host = document.querySelector(`[${TAG_ATTR}]`);
  if (!isTagShown(page)) {
    host?.remove();
    page.tags.hideNotice();
    return;
  }
  // the tag is not shown without a current page
  let tag = host;
  if (tag && tag.getAttribute(TAG_ATTR) !== page.current!.key) {
    tag.remove();
    tag = null;
  }
  if (!tag) {
    const title = titleElement();
    if (!title) {
      return;
    }
    tag = page.tags.hostFor(page.current!.pr);
    title.after(tag);
  }
  page.tags.show(tag, page.current!.pr);
  page.tags.showNotice([page.current!.pr.repo]);
}

/** The panel went away: the tag shows again, as the bridge has it now (the panel may have asked for an update). */
export async function tagAfterPanel(page: FilesChangedPage) {
  refreshTag(page);
  const mine = page.current;
  const answer = await page.tags.look([mine!.pr], { force: true }); // called while a page is page.current
  if (answer.ok && page.current === mine) {
    refreshTag(page);
  }
}
