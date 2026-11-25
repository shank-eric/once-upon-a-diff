/*
 * What the reviewer and the bridge do to the drafted comments: refresh loads the bridge's rows, act sends a button's action,
 * Copy and Copy as gh script go to the clipboard. Each changes the draft store and asks render() to work it out again.
 * Copy's "Copied" and the label timers are cleared in resetStore (draft-store.ts).
 */
import { actOnDraft } from './draft-act.ts';
import { createDraftCopy } from './draft-copy.ts';
import { settling, type DraftStore } from './draft-store.ts';
import type { DraftModel } from './draft-model.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftAction } from '@once-upon-a-diff/contracts/types';

const REFRESH_MS = 10000;

export function createDraftEvents(context: PanelContext, store: DraftStore, model: DraftModel) {
  const { opts } = context;
  const { render } = model;

  async function refresh(force: boolean) {
    if (!opts.drafts) {
      return;
    }
    if (!force && Date.now() - store.loadedAt < REFRESH_MS) {
      return render();
    }
    store.loadedAt = Date.now();
    try {
      const result = await opts.drafts.load();
      store.rows = result.drafts || [];
      store.loadError = result.error || null;
      store.answered = true;
    } catch (e) {
      store.loadError = (e && (e as Error).message) as string | null;
    }
    render();
  }

  const act = (step: number, index: number, action: DraftAction) =>
    actOnDraft({ context, store, render }, step, index, action);

  function reloadPage() {
    if (opts.reloadPage) {
      opts.reloadPage();
    }
  }

  /** The bridge can drop an add's mark once it is confirmed: asked once, after the draw that found it due. */
  function settleDraft(step: number, index: number, key: string) {
    opts.drafts!.act(step, index, 'settle', key).then(
      (result) => {
        store.rows = result.drafts || store.rows;
        render();
      },
      () => settling.delete(key),
    );
  }

  const { copyComment, copyScript } = createDraftCopy(context, store, model);

  return { refresh, act, copyComment, copyScript, reloadPage, settleDraft };
}

export type DraftEvents = ReturnType<typeof createDraftEvents>;
