// GitHub navigates without reloading (Turbo and React routes), so the router watches the URL as well as navigation events.
import { pageKindOf } from '@once-upon-a-diff/github-page/pages';
import { extensionAlive } from './bridge.ts';
import { createFilesChangedPage } from './pages/files-changed/index.ts';
import { createConversationPage } from './pages/conversation.ts';
import { createPullListPage } from './pages/pull-list.ts';
import { createRefreshPage } from './refresh.ts';
import type { RouteReason } from './route.ts';

const TICK_MS = 700;
const BACK_MS = 1000; // focus and visibilitychange both fire on coming back: one 'back' for the two
const NAVIGATION_EVENTS = ['turbo:load', 'turbo:render', 'popstate', 'pageshow'];

/** Starts the router and every page. */
export function startContentScript() {
  const pages = [
    createFilesChangedPage(),
    createPullListPage(),
    createConversationPage(),
    createRefreshPage(),
  ];
  let lastHref = location.href;
  let lastBack = 0;

  function route(reason: RouteReason) {
    if (!extensionAlive() || (reason === 'tick' && document.visibilityState !== 'visible')) {
      return;
    }
    const navigated = location.href !== lastHref;
    lastHref = location.href;
    const kind = pageKindOf(location);
    for (const page of pages) {
      page.route({ kind, navigated, reason });
    }
  }

  setInterval(() => route('tick'), TICK_MS);
  for (const type of NAVIGATION_EVENTS) {
    window.addEventListener(type, () => route('event'));
  }
  const back = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastBack > BACK_MS) {
      lastBack = Date.now();
      route('back');
    }
  };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
  for (const page of pages) {
    page.start();
  }
}
