// Copy's "Copied" and the label timers are the part's, and are cleared in destroy().
import { createDraftStore, resetStore } from './store.ts';
import { createDraftModel } from './model.ts';
import { createDraftEvents } from './events.ts';
import { createDraftViews } from './views.ts';
import type { PanelContext } from '../host/context.ts';
import type { Drafts } from './type.ts';

export function createDrafts(context: PanelContext): Drafts {
  const store = createDraftStore();
  const model = createDraftModel(context, store, (step, index, key) =>
    events.settleDraft(step, index, key),
  );
  const events = createDraftEvents(context, store, model);
  const { render } = model;
  const views = createDraftViews(context, store, events, render);
  const reset = () => resetStore(store);

  function destroy() {
    store.alive = false;
    reset();
  }

  return {
    chapterCommentsView: views.chapterCommentsView,
    allCommentsView: views.allCommentsView,
    refresh: events.refresh,
    act: events.act,
    render,
    reset,
    reloadPage: events.reloadPage,
    copyScript: events.copyScript,
    waitingOnPage: model.waitingOnPage,
    destroy,
  };
}
