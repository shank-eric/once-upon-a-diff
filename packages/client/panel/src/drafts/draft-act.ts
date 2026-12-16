/*
 * A button's action on a drafted comment (Add to my review, Add to fix before push, Dismiss, Restore): sent to the bridge,
 * with the answer kept in the draft store.
 */
import { errorText } from '../host/error-text.ts';
import { keyOf, reviewErrors, type DraftStore } from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftAction } from '@once-upon-a-diff/contracts/types';

const rowKey = (store: DraftStore, step: number, index: number) => {
  const row = store.rows.find(
    (candidate) => candidate.chapter === step && candidate.index === index,
  );
  return row && row.key ? row.key : keyOf(step, index);
};

type Act = { context: PanelContext; store: DraftStore; render: () => void };
type ActResult = Awaited<ReturnType<NonNullable<PanelContext['opts']['drafts']>['act']>>;

const keepResult = (store: DraftStore, result: ActResult) => {
  store.rows = result.drafts || store.rows;
  store.loadError = result.error || null;
  store.loadedAt = Date.now();
};

const afterAct = (context: PanelContext, action: DraftAction, result: ActResult) => {
  if (action === 'fix') {
    context.fixes.refresh(); // it's in Fix before push now
  }
  if (action === 'review' && result.added) {
    context.shell.message(
      `Added to your pending review${result.added.started ? ' (started a new one)' : ''}. Nobody else sees it until you submit the review.`,
    );
  }
};

/** A button's action on a draft, sent to the bridge: the draft store takes the answer, and the comments are drawn again. */
export async function actOnDraft(
  { context, store, render }: Act,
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
    keepResult(store, result);
    if (addingNow) {
      reviewErrors.delete(key);
    }
    afterAct(context, action, result);
  } catch (e) {
    const why = String(errorText(e));
    if (addingNow) {
      reviewErrors.set(key, why); // shown on the draft, which keeps its buttons
    } else {
      shell.message(`Couldn't save that: ${why}`);
    }
  }
  render();
}
