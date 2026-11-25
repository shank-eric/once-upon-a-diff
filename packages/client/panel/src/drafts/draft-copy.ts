/*
 * Copy on a drafted comment and Copy as gh script: to the clipboard, else selecting the text for Cmd+C. "Copied" and the label
 * timers are cleared in resetStore (draft-store.ts).
 */
import { COPIED_LABEL_MS } from '@once-upon-a-diff/ui-kit/components/copy-button';
import { writeClipboard } from '@once-upon-a-diff/ui-kit/clipboard';
import { reviewScript } from './review-script.ts';
import { keyOf, type DraftStore } from './draft-store.ts';
import type { DraftModel } from './draft-model.ts';
import type { PanelContext } from '../host/context.ts';

/** Selects the element's text, so Cmd+C works when the clipboard said no. */
function selectText(element: Element): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection() as Selection; // null only in a frame with no browsing context
  selection.removeAllRanges();
  selection.addRange(range);
}

export function createDraftCopy(context: PanelContext, store: DraftStore, model: DraftModel) {
  const { story, shell } = context;
  const { data } = story;
  const { $ } = shell;
  const { scriptable } = model;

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

  return { copyComment, copyScript };
}
