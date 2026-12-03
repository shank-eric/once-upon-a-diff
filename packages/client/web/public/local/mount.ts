/*
 * The story panel on the local page, the same one the extension puts on
 * GitHub, with the page's own callbacks: the bridge keeps its state, its
 * questions and its drafts, Add to fix before push makes a note, and the
 * panel's Fix before push sends the notes to a Claude session.
 */
import { storyOverlay, type InitialUi } from '/assets/panel/shell/overlay/index.ts';
import { bridgeOptions } from '/assets/panel/host/bridge-options.ts';
import { REGION_SHEETS } from '/assets/panel/shell/sheets.ts';
import { createHostPage } from '/assets/github-page/diff-dom.ts';
import { LOCAL_HOST_LINKS } from './host.ts';
import type { PanelHost } from '/assets/panel/host/host.ts';
import type { LocalNote } from '/assets/types.ts';
import { ROUTES } from '/assets/contracts/routes.ts';
import { bridgeProblem, type BridgeError } from '/assets/bridge-client/client.ts';
import { page, bridge, pageUrl, PARAMS, STORY_ID, usage } from './page.ts';
import { narrow, reveal, unnarrow, setNotes, upsertNote } from '/assets/local/actions.ts';
import { store, storyOf } from '/assets/local/store.ts';

/** The panel's host here: the local diff view's DOM (it has GitHub's /changes shapes) and the page's fetch to the bridge. */
const host: PanelHost = {
  createPage: createHostPage,
  client: bridge,
  storyId: STORY_ID,
  pageUrl,
  ...LOCAL_HOST_LINKS,
  count: usage.count,
};

const panelData = () => ({ ...storyOf(), local: undefined });

function statusError(err: BridgeError): never {
  throw Object.assign(err, { code: bridgeProblem(err) });
}

/** Add to fix before push: the bridge makes the draft a note (once), which joins the checklist and the diff. */
async function addToFixBeforePush(chapter: number, index: number, key?: string) {
  const note = (await bridge.ask(ROUTES.noteAdd, {
    params: PARAMS,
    body: { chapter, index, key },
  })) as LocalNote;
  upsertNote(note);
  store.flush();
  return bridge.ask(ROUTES.draftsRead, { params: PARAMS });
}

export function mount(initial: InitialUi) {
  if (page.overlay) {
    page.overlay.destroy();
  }
  const common = bridgeOptions(host);
  page.overlay = storyOverlay(
    panelData(),
    {
      ...common,
      initial,
      host: 'this page',
      stylesheets: {
        page: '/assets/panel/css/page.css',
        panel: '/assets/panel/css/panel.css',
        regions: REGION_SHEETS.map((sheet) => `/assets/panel/${sheet}`),
        ui: '/assets/ui-kit/css/ui.css',
        tokens: '/assets/ui-kit/css/tokens.css',
      },
      commentsTitle: 'Fix before push (drafted)',
      onState: (panelState) => {
        page.lastUi = { ...panelState, hidden: false };
        bridge.ask(ROUTES.storyUiWrite, { params: PARAMS, body: page.lastUi }).catch(() => {});
      },
      // a drag: the new size is every story's (prefs.json), here and on GitHub
      onLayout: (layout) => {
        page.layout = { ...page.layout, ...layout };
        bridge.ask(ROUTES.storyPrefsWrite, { params: PARAMS, body: { layout } }).catch(() => {});
      },
      onFilter: narrow,
      reveal,
      onClose: () => {
        page.overlay = null;
        store.set({ panelOpen: false, hidden: true });
        unnarrow();
        bridge
          .ask(ROUTES.storyUiWrite, { params: PARAMS, body: { ...page.lastUi, hidden: true } })
          .catch(() => {});
      },
      fixes: {
        ...common.fixes,
        // the panel's notes changed (sent, fixed, edited): the diff and the checklist show the same
        onChange: (view) => {
          // the view's notes are notes.json's, each with its state (shared FixNote leaves out `at`, `done`...)
          setNotes(view.notes);
          store.flush();
        },
      },
      shots: {
        load: (file) => bridge.ask(ROUTES.storyShot, { params: { ...PARAMS, name: file } }),
      },
      drafts: {
        ...common.drafts,
        act: (chapter, index, action, key) =>
          action === 'fix'
            ? addToFixBeforePush(chapter, index, key)
            : common.drafts.act(chapter, index, action, key),
      },
      // the story or the commits moved: local.js reloads and redraws
      onPulse: (pulse) => {
        if (pulse.version !== storyOf().version && page.onVersion) {
          page.onVersion(pulse.version);
        }
      },
      status: () => bridge.ask(ROUTES.storyStatus, { params: PARAMS }).catch(statusError),
      // Start listening: the story's own routes type the listen line into an idle session (the board's routes need the board's key)
      listen: {
        sessions: () => bridge.ask(ROUTES.storyListenSessions, { params: PARAMS }),
        start: async (session, target) => {
          await bridge.ask(ROUTES.storyListen, {
            params: PARAMS,
            body: { session, scope: target.scope },
          });
        },
        queue: async (target) => {
          await bridge.ask(ROUTES.storyListenQueue, {
            params: PARAMS,
            body: { scope: target.scope },
          });
        },
      },
    },
    host,
  );
  store.set({ panelOpen: true, hidden: false }); // Send needs the panel that is now open
}

/** Mounts again on the step and scroll the panel has now (a redraw under it). */
export function remount() {
  if (!store.get().hidden) {
    mount(
      page.overlay ? { ...page.overlay.state, bodyScroll: page.overlay.bodyScroll } : page.lastUi,
    );
  }
}
