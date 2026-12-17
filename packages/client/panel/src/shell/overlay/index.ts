// Clicks only expand controls and one file's own Viewed toggle, and only on the reviewer's own click in the panel.
// Each part gets the shared `context` and reaches the others through it at call time, so no module imports another's state.

import { createStoryModel } from '../../state/story-model.ts';
import { buildParts, createContext } from './parts.ts';
import { createApi } from './api.ts';
import { createPulseWatcher } from './pulse.ts';
import type { StoryData } from '@once-upon-a-diff/contracts/types';
import type { PanelOptions } from '../../host/context.ts';
import type { PanelHost } from '../../host/host.ts';

export type { PanelContext, PanelOptions } from '../../host/context.ts';
export type { InitialUi } from '../../state/initial-ui.ts';

// the pure helpers the content script, the local page and the tests use
export { draftView, shownIn } from '../../drafts/index.ts';
export { fixSummary } from '../../fixes/index.ts';
export { changingOf } from '../../fixes/working.ts';
export { chapterKeyOf, finishedInOf, chapterNumbers } from '@once-upon-a-diff/terms/chapters';
export { inferReadSteps, viewedEarlyCheck } from '../../reading/read-checks.ts';
export { placePills, pillMarker } from '../../components/file-refs.ts';
export { requestLine } from '../../rebuild/freshness/index.ts';
export { rebuildAsk, rebuildLine } from '../../rebuild/rebuild.ts';
export { expandDirOf, expandStep, EXPAND_ALL_FAR } from '../../reading/expand.ts';

export function storyOverlay(input: StoryData, opts: PanelOptions, host: PanelHost) {
  if (window.__onceUponOverlay) {
    window.__onceUponOverlay.destroy();
  }
  const story = createStoryModel(input);
  const initial = opts.initial || {};
  const context = createContext(story, opts, host);
  const { state } = context;

  const pulse = createPulseWatcher(context);

  buildParts(context, host);
  context.shell.isolateKeys();
  pulse.start();
  pulse.watchPage();

  function destroy() {
    context.reading.leave();
    context.reading.destroy();
    context.filter.destroy();
    context.shell.clearMessageTimer();
    context.questions.destroy();
    context.chatDock.destroy();
    context.working.destroy();
    context.drafts.destroy();
    context.navigation.destroy();
    context.scroll.destroy();
    pulse.stop();
    context.expander.cancel();
    context.shell.stopResizing();
    context.filter.unhideAll();
    context.shell.unmount();
    context.viewed.destroy();
    if (window.__onceUponOverlay === api) {
      delete window.__onceUponOverlay;
    }
  }
  context.destroy = destroy;

  const { shell } = context;
  shell.mount();
  shell.setWidth(
    Number.isFinite(initial.width)
      ? state.width
      : Math.min(state.width, Math.round(window.innerWidth * 0.4)),
  );
  shell.setCollapsed(state.collapsed);
  context.chatDock.setOpen(state.chatOpen);
  context.body.render();
  if (Number.isFinite(initial.bodyScroll)) {
    shell.$('.ou-body')!.scrollTop = initial.bodyScroll as number; // a live redraw keeps your place
  }
  context.drafts.refresh(true);
  context.freshness.refresh();
  context.reading.refresh();
  context.reading.start();
  context.filter.apply();
  context.filter.watch();
  context.navigation.reportPosition();

  const api = createApi(context, input);
  window.__onceUponOverlay = api;
  return api;
}

/** What storyOverlay returns: the panel on the page, for its host. */
export type StoryOverlay = ReturnType<typeof storyOverlay>;
