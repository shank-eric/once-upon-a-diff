/*
 * What the reviewer and the bridge do to the drafted comments: refresh loads the bridge's rows, act sends a button's action,
 * Copy and Copy as gh script go to the clipboard. Each changes the draft store and asks render() to work it out again.
 * Copy's "Copied" and the label timers are cleared in resetStore (draft-store.ts).
 */
import { COPIED_LABEL_MS } from '@once-upon-a-diff/ui-kit/components/copy-button';
import { writeClipboard } from '@once-upon-a-diff/ui-kit/clipboard';
import { reviewScript } from './review-script.ts';
import { keyOf, reviewErrors, settling, type DraftStore } from './draft-store.ts';
import type { DraftModel } from './draft-model.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftAction } from '@once-upon-a-diff/contracts/types';

const REFRESH_MS = 10000;

/** Selects the element's text, so Cmd+C works when the clipboard said no. */
function selectText(element: Element): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection() as Selection; // null only in a frame with no browsing context
  selection.removeAllRanges();
  selection.addRange(range);
}

export function createDraftEvents(context: PanelContext, store: DraftStore, model: DraftModel) {
  const { story, opts, shell } = context;
  const { data } = story;
  const { $ } = shell;
  const { render, scriptable } = model;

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

  const rowKey = (step: number, index: number) => {
    const row = store.rows.find(
      (candidate) => candidate.chapter === step && candidate.index === index,
    );
    return row && row.key ? row.key : keyOf(step, index);
  };

  async function act(step: number, index: number, action: DraftAction) {
    const addingNow = action === 'review' || action === 'fix';
    if (addingNow) {
      store.adding.add(`${keyOf(step, index)}:${action}`);
      shell.redraw();
    }
    const key = rowKey(step, index);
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

  // ---------- Copy

  /** Says how a copy went on its button for a moment (the label goes back by itself). */
  function showCopied(key: string, label: string) {
    clearTimeout(store.copyTimers.get(key));
    store.copied.set(key, label);
    store.copyTimers.set(
      key,
      setTimeout(() => {
        store.copyTimers.delete(key);
        store.copied.delete(key);
        shell.redraw();
      }, COPIED_LABEL_MS),
    );
    shell.redraw();
  }

  /** A drafted comment's Copy: the clipboard, else selecting the comment's text and execCommand. */
  function copyComment(step: number, index: number, text: string) {
    context.count('panel.draft.copy');
    const key = keyOf(step, index);
    writeClipboard(text).then((ok) => {
      if (!store.alive) {
        return;
      }
      if (ok) {
        return showCopied(key, 'Copied');
      }
      const pre = $(`.ou-comment[data-n="${step}"][data-i="${index}"] pre`);
      if (pre) {
        selectText(pre);
      }
      let done = false;
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
      showCopied(key, done ? 'Copied' : 'Select and copy');
    });
  }

  /** Copy as gh script: copies the script, and nothing else. Running it is the reviewer's call. */
  function copyScript() {
    context.count('panel.draft.script');
    const drafts = scriptable();
    if (!drafts || !drafts.comments.length) {
      return;
    }
    let text;
    try {
      text = reviewScript({ repo: data.pr.repo, number: data.pr.number, ...drafts });
    } catch (e) {
      shell.message(`Couldn't make the script: ${(e as Error).message}`);
      return;
    }
    writeClipboard(text).then((ok) => {
      if (!store.alive) {
        return;
      }
      if (!ok) {
        store.scriptText = text; // shown selected, so Cmd+C works
      }
      showCopied('script', ok ? 'Copied' : 'Select and copy');
      const pre = !ok && $('.ou-script');
      if (pre) {
        selectText(pre);
      }
    });
  }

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

  return { refresh, act, copyComment, copyScript, reloadPage, settleDraft };
}

export type DraftEvents = ReturnType<typeof createDraftEvents>;
