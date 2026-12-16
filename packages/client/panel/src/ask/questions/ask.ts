/*
 * The Ask box under the list: a typed question survives the panel being redrawn under it (the story changed on disk, a setting
 * flipped), and goes to the bridge inbox through opts.ask.
 */
import { html } from '/assets/preact.mjs';
import { askDrafts } from '../question-list.ts';
import { errorText } from '../../host/error-text.ts';
import type { QState } from './state.ts';
import type { PanelContext } from '../../host/context.ts';

export function createAsk(context: PanelContext, memo: QState, refresh: () => Promise<boolean>) {
  const { state, opts, shell } = context;
  // a typed question survives the panel being redrawn under it (the story changed on disk, a setting flipped)
  const storyId = String(context.story.data.id || '');
  let askText: HTMLTextAreaElement | null = null;
  /** Called with the Ask box's textarea when it first goes on the page: puts back what was typed and not sent. */
  const seedAsk = (textarea: HTMLTextAreaElement | null) => {
    if (textarea && textarea !== askText) {
      textarea.value = askDrafts.take(storyId);
    }
    askText = textarea;
  };

  const typedText = () => (askText?.value ?? '').trim();

  /** What was typed while the question was out stays (and stays kept). */
  const forgetSent = (text: string) => {
    if (askText && askText.value.trim() === text) {
      askText.value = '';
      askDrafts.forget(storyId);
    }
  };

  const sentMessage = () => {
    const health = context.statusLight.current;
    return health && !health.listening
      ? 'Queued in the bridge inbox. No Claude session is listening yet, so it will wait.'
      : 'Sent to the bridge inbox.';
  };

  async function send(event: Event) {
    event.preventDefault();
    const text = typedText();
    if (memo.sending || !text || !opts.ask || !askText) {
      return; // one send at a time: Cmd+Enter submits whatever the button says
    }
    memo.sending = true;
    shell.redraw();
    try {
      await opts.ask({
        text,
        step: state.n,
        chapter: context.navigation.stepLabel(),
        chapter_key: context.chapter()?.key ?? null,
        file: context.navigation.topFile || context.page.fileAtTop(),
      });
      forgetSent(text);
      shell.message(sentMessage());
      await refresh();
      context.chatDock.scrollToLatest();
    } catch (err) {
      shell.message(`Couldn't send the question: ${errorText(err)}`);
    } finally {
      memo.sending = false;
      shell.redraw();
    }
  }

  /** The Ask box under the list. */
  function askView() {
    return html`<form class=${opts.ask ? 'ou-ask' : 'ou-ask ou-off'} onSubmit=${send}>
          <textarea placeholder="Ask about this step. The list above holds the whole story (Cmd+Enter sends it to the bridge inbox)" rows="1" aria-label="Question" ref=${seedAsk} onInput=${() => askDrafts.keep(storyId, askText?.value ?? '')} onKeyDown=${(
            event: KeyboardEvent,
          ) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              (event.currentTarget as HTMLElement).closest('form')?.requestSubmit();
            }
          }}></textarea>
          <button type="submit" disabled=${memo.sending}>Ask</button>
        </form>`;
  }

  return { askView };
}
