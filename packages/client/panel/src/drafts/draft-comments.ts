/*
 * Drafted comments: each chapter's, and the Overview's list of all of them, with their state from opts.drafts: posted, in the
 * reviewer's pending review, dismissed, a fix-before-push note (and whether it's sent or fixed), or still a draft. The buttons
 * are Copy, Dismiss, Restore, Add to my review (GitHub) and Add to fix before push (with opts.fixes), and on a PR's Overview,
 * Copy as gh script (review-script.ts) for every draft still to post. Posted is what gh finds on the PR.
 *
 * Three modules, joined here over one draft store (draft-store.ts): draft-model.ts works out each comment's state, and the
 * counts that sum them up, from the bridge's rows and the page; draft-views.ts draws what it worked out; draft-events.ts is
 * what the buttons and the bridge do. What the old string panel rewrote by hand, a state the part keeps is reset where it
 * rebuilt it: reset() when the body is drawn again for a step, render() for the buttons and the toggles.
 *
 * Copy's "Copied" and the label timers are the part's, and are cleared in destroy().
 */
import { createDraftStore, resetStore } from './draft-store.ts';
import { createDraftModel } from './draft-model.ts';
import { createDraftEvents } from './draft-events.ts';
import { createDraftViews } from './draft-views.ts';
import type { PanelContext } from '../host/context.ts';
import type { Drafts } from './drafts-type.ts';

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
