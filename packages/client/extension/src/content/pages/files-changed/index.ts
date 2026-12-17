// Makes no network call of its own: everything goes through the service worker. Only the panel clicks GitHub's controls.
import { extensionAlive, bridge } from '../../bridge.ts';
import { loadPrefsCopy, storePrefsCopy, tabSession } from '../../storage.ts';
import { createPrTags } from '../../pr-tags.ts';
import { createWhitespaceCheck, prefsStore } from '../hide-whitespace.ts';
import { TAG_ATTR, panelOnPage, type FilesChangedPage } from './page.ts';
import { checkForUpdates, keepPanelPlace, mount, sync, unmount } from './sync.ts';
import { openPanel } from './panel.ts';
import { refreshTag, tagAfterPanel } from './tag.ts';
import { toggle } from './toggle.ts';
import type { PageRoute } from '../../route.ts';

export function createFilesChangedPage() {
  const page: FilesChangedPage = {
    current: null,
    syncing: false,
    tags: undefined as unknown as FilesChangedPage['tags'], // set just below: createPrTags' first look reads page.current
    sync: () => sync(page),
    mount: () => mount(page),
    unmount: () => unmount(page),
    refreshTag: () => refreshTag(page),
    tagAfterPanel: () => tagAfterPanel(page),
    openPanel: () => openPanel(page),
    checkForUpdates: (version) => checkForUpdates(page, version),
    keepPanelPlace: (key) => keepPanelPlace(page, key),
  };
  page.tags = createPrTags({
    attr: TAG_ATTR,
    onStory: () => openPanel(page),
    scope: () => (page.current ? [page.current.pr] : []),
    // the poll: no story yet and it is queued or building (every 10 s), or the bridge is down (every 30 s)
    onDue: () => {
      if (page.current && !page.current.data && page.current.status !== 'loading') {
        page.current = null;
        sync(page);
      }
    },
  });

  // ---------- Hide whitespace: GitHub's ?w=1, remembered in the bridge's prefs.json (the local page's setting too)
  const checkWhitespace = createWhitespaceCheck({
    prefs: prefsStore({ call: bridge.call, load: loadPrefsCopy, store: storePrefsCopy }),
    session: tabSession,
    keepPanelPlace: (key) => keepPanelPlace(page, key),
  });
  const whitespaceCheck = async () => {
    if (extensionAlive()) {
      await checkWhitespace();
    }
  };

  const isAwaitingStory = () =>
    !!page.current && !page.current.id && page.current.status !== 'loading';
  const isPanelDue = () =>
    !!page.current && !!page.current.data && !page.current.ui.hidden && !panelOnPage();
  const isTagMissing = () =>
    !!page.current &&
    !!page.tags.resultOf(page.current.pr) &&
    !document.querySelector(`[${TAG_ATTR}]`);

  /** Every URL change, tick, navigation event and coming back to the tab, from the router. */
  function route({ navigated, reason }: PageRoute) {
    if (navigated) {
      whitespaceCheck().catch(() => {});
      sync(page);
    } else if (reason === 'event') {
      sync(page);
    } else if (reason === 'back') {
      // with a story, the panel's tick looks on focus, and Story or the toolbar button looks before showing it
      if (isAwaitingStory()) {
        page.current = null; // no story yet: look again (another tab may have asked for one, or it may be done)
        sync(page);
      }
    } else if (isPanelDue()) {
      sync(page);
    } else if (isTagMissing()) {
      refreshTag(page); // GitHub swapped out <body> or redrew the header
    }
  }

  /** The first look at the page: a ?w=1 reload, if any, comes before the panel docks. */
  function start() {
    if (extensionAlive()) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message && message.type === 'toggle') {
          toggle(page);
        }
        // a tab opened before the port and token were saved looks again as soon as they are (the worker tells it)
        if (message && message.type === 'settings-changed' && page.current && !page.current.data) {
          page.current = null;
          sync(page);
        }
      });
    }
    whitespaceCheck()
      .catch(() => {})
      .finally(() => sync(page));
  }

  return { route, start };
}
