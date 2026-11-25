/*
 * The toolbar button on the Files changed page: show or hide the panel, or say why there is none.
 */
import { noStoryWhy } from '../../bridge-words.ts';
import { savePanelUi } from '../storage.ts';
import { toast } from '../components/toast.ts';
import { panelOnPage, prOfLocation, type FilesChangedPage } from './files-changed-page.ts';

/** Why there's no panel to show, for the toolbar button's toast. */
function whyNoStory(page: FilesChangedPage) {
  if (!page.current) {
    return '';
  }
  return noStoryWhy(page.current.status, page.current.problem);
}

/** The toolbar button (or Alt+Shift+S): show or hide the panel. */
export async function toggle(page: FilesChangedPage) {
  const pr = prOfLocation();
  if (!pr) {
    return toast("Once Upon a Diff works on a pull request's Files changed page.");
  }
  if (!page.current || page.current.key !== pr.key || !page.current.data) {
    await page.sync();
    if (!page.current || !page.current.data) {
      return toast(whyNoStory(page) || 'No story for this PR.');
    }
  }
  if (page.current.overlay && panelOnPage()) {
    page.current.ui = { ...page.current.overlay.state, hidden: true };
    page.unmount();
    page.tagAfterPanel();
    savePanelUi(page.current.key, page.current.ui);
  } else {
    await page.openPanel();
  }
}
