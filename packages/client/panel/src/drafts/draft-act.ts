/*
 * A button's action on a drafted comment (Add to my review, Add to fix before push, Dismiss, Restore): sent to the bridge,
 * with the answer kept in the draft store.
 */
import { keyOf, reviewErrors, type DraftStore } from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftAction } from '@once-upon-a-diff/contracts/types';

const rowKey = (store: DraftStore, step: number, index: number) => {
  const row = store.rows.find(
    (candidate) => candidate.chapter === step && candidate.index === index,
  );
  return row && row.key ? row.key : keyOf(step, index);
};

/** A button's action on a draft, sent to the bridge: the draft store takes the answer, and the comments are drawn again. */
export async function actOnDraft(
  { context, store, render }: { context: PanelContext; store: DraftStore; render: () => void },
  step: number,
  index: number,
  action: DraftAction,
) {
  const { story, opts, shell } = context;
  const { data } = story;
  const addingNow = action === 'review' || action === 'fix';
  if (addingNow) {
    store.adding.add(`${keyOf(step, index)}:${action}`);
    shell.redraw();
  }
  const key = rowKey(store, step, index);
  try {
    // the draft's key says which one this was: the bridge refuses (409) if the story on disk has another there now
    const result = await opts.drafts!.act(
      step,
      index,
      action,
      store.drawnKeys.get(data.chapters[step - 1]?.comments?.[index] as object),
    ); // its buttons show only with opts.drafts
    store.rows = result.drafts || store.rows;
    store.loadError = result.error || null;
    store.loadedAt = Date.now();
    if (addingNow) {
      reviewErrors.delete(key);
    }
    if (action === 'fix') {
      context.fixes.refresh(); // it's in Fix before push now
    }
    if (action === 'review' && result.added) {
      shell.message(
        `Added to your pending review${result.added.started ? ' (started a new one)' : ''}. Nobody else sees it until you submit the review.`,
      );
    }
  } catch (e) {
    const why = e && (e as Error).message ? (e as Error).message : String(e);
    if (addingNow) {
      reviewErrors.set(key, why); // shown on the draft, which keeps its buttons
    } else {
      shell.message(`Couldn't save that: ${why}`);
    }
  }
  render();
}
