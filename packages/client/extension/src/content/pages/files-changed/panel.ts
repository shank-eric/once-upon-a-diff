/*
 * The story panel on the Files changed page: its host (GitHub's diff DOM, the bridge through the service worker), its
 * callbacks, and the tag's Story, which shows it again.
 */
import { GITHUB_HOST_LINKS } from '@once-upon-a-diff/github-page/ranges';
import { bridgeOptions } from '@once-upon-a-diff/panel/host/bridge-options';
import { createHostPage } from '@once-upon-a-diff/github-page/diff-dom';
import { REGION_SHEETS } from '@once-upon-a-diff/panel/shell/sheets';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { bridgeProblem } from '@once-upon-a-diff/bridge-client/client';
import { bridge, usage } from '../../bridge.ts';
import { createListenOption } from '../../listen.ts';
import { savePanelUi } from '../../storage.ts';
import { requestFor } from '../../tag-model.ts';
import { toast } from '../../components/toast.ts';
import { type CurrentPage, type FilesChangedPage } from './page.ts';
import type { BridgeAnswer } from '../../bridge.ts';
import type { PanelOptions } from '@once-upon-a-diff/panel/shell/overlay/index';
import type { PanelHost } from '@once-upon-a-diff/panel/host/host';

/** The question's answer body, or an Error: the bridge not running, or its message. */
function answerBody<T>(answer: BridgeAnswer<T>): T {
  if (!answer.ok) {
    throw new Error(
      answer.error === 'unreachable' ? 'the bridge is not running' : (answer.error as string),
    );
  }
  return answer.body;
}

/** The bridge's answer body, or an Error with its message. */
async function bodyOf<T>(answerPromise: Promise<BridgeAnswer<T>>): Promise<T> {
  const answer = await answerPromise;
  if (!answer.ok) {
    throw new Error(answer.error as string);
  }
  return answer.body;
}

/** The panel's host here: GitHub's diff DOM, and the bridge through the service worker. */
export function panelHost(storyId: string): PanelHost {
  return {
    createPage: createHostPage,
    client: bridge,
    storyId,
    pageUrl: () => location.href,
    ...GITHUB_HOST_LINKS,
    count: usage.count,
  };
}

/** The panel's callbacks, all through the bridge. */
export function panelOptions(
  page: FilesChangedPage,
  key: string,
  storyId: string,
): Omit<PanelOptions, 'initial'> {
  const params = { id: storyId };
  return {
    ...bridgeOptions(panelHost(storyId)),
    host: 'GitHub',
    stylesheets: {
      page: chrome.runtime.getURL('panel/page.css'),
      panel: chrome.runtime.getURL('panel/panel.css'),
      regions: REGION_SHEETS.map((sheet) => chrome.runtime.getURL(`panel/${sheet}`)),
      ui: chrome.runtime.getURL('ui-kit/ui.css'),
      tokens: chrome.runtime.getURL('ui-kit/tokens.css'),
    },
    onState: (panelState) => {
      if (!page.current || page.current.key !== key) {
        return;
      }
      page.current.ui = { ...panelState, hidden: false };
      savePanelUi(key, page.current.ui);
    },
    // a drag: the new size is every story's (prefs.json), here and on the local page
    onLayout: (layout) => {
      bridge.call(ROUTES.prefsWrite, { body: { layout } }).catch(() => {});
    },
    onClose: () => {
      if (!page.current || page.current.key !== key) {
        return;
      }
      page.current.overlay = null;
      page.current.ui = { ...page.current.ui, hidden: true };
      savePanelUi(key, page.current.ui);
      page.tagAfterPanel();
      toast(
        'Story hidden. Click the Once Upon a Diff toolbar button (or Alt+Shift+S) to bring it back.',
      );
    },
    ask: async (question) => {
      const answer = await bridge.call(ROUTES.questionAsk, {
        params,
        body: { ...question, url: location.href },
      });
      return answerBody(answer);
    },
    // only when the reviewer clicks Reload page
    reloadPage: async () => {
      await page.keepPanelPlace();
      location.reload();
    },
    freshness: () => bodyOf(bridge.call(ROUTES.storyFreshness, { params })),
    requestUpdate: (base, { retell = false }: { retell?: boolean } = {}) =>
      bodyOf(
        bridge.call(ROUTES.buildRequest, {
          body: requestFor({ act: 'update', base }, (page.current as CurrentPage).pr, { retell }),
        }),
      ),
    status: async () => {
      const answer = await bridge.call(ROUTES.status, { query: { story: storyId } });
      if (answer.ok) {
        return answer.body;
      }
      throw Object.assign(new Error(answer.error as string), { code: bridgeProblem(answer) });
    },
    // Start listening: type the listen line into an idle Claude Code session, through the bridge's board
    listen: createListenOption(bridge.call, storyId),
    // a hidden tab doesn't pulse: this keeps the story's listener from stopping while the page is still open
    stillOpen: (signal) => bridge.call(ROUTES.storySeen, { params }, { signal }),
    // the story changed on disk (Claude filled in a chapter): redraw in place
    onPulse: (pulse) => {
      if (page.current && page.current.key === key && pulse.version !== page.current.version) {
        page.checkForUpdates(pulse.version);
      }
    },
  };
}

/** The tag's Story: show the panel again, from the story as it is now. */
export async function openPanel(page: FilesChangedPage) {
  if (!page.current || !page.current.data) {
    return;
  }
  await page.checkForUpdates();
  page.current.ui = { ...page.current.ui, hidden: false };
  page.mount();
  savePanelUi(page.current.key, page.current.ui);
  page.refreshTag();
}
