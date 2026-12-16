/*
 * How the drafted comments are drawn: each comment with its state line and buttons, a chapter's list, the Overview's list of
 * all of them, and the toggles under the title. All of it is read from the draft store, which draft-model.ts filled in the one
 * render() pass, so a count and the rows it counts agree. The buttons call what draft-events.ts does.
 */
import { html } from '/assets/preact.mjs';
import { Section } from '../components/section.ts';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import { capitalize } from '@once-upon-a-diff/terms/text';
import { lineView } from './draft-line-view.ts';
import { togglesView } from './draft-toggles.ts';
import { keyOf, type DraftStore, type Model } from './draft-store.ts';
import type { DraftEvents } from './draft-events.ts';
import type { PanelContext } from '../host/context.ts';
import type { Chapter, DraftComment } from '@once-upon-a-diff/contracts/types';
import { toSide } from '@once-upon-a-diff/terms/line-refs';

function whereView(context: PanelContext, comment: DraftComment) {
  const general = !comment.line || /^\(/.test(comment.path || '');
  if (general) {
    return 'General PR comment';
  }
  const rel = context.refs.fileOf(comment.path);
  if (!rel) {
    return html`On <code>${comment.path}${`:${comment.line}`}</code>`;
  }
  const line = { side: toSide(comment.side), start: comment.line, end: comment.line };
  return html`On <code ...${context.refs.jumpProps(rel, line)}>${comment.path}:${comment.line}</code>`;
}

const ALL_COMMENTS_OPEN = 4; // more drafts than this and the Overview's list starts folded
export function createDraftViews(
  context: PanelContext,
  store: DraftStore,
  events: Pick<DraftEvents, 'act' | 'copyComment' | 'copyScript' | 'reloadPage'>,
  render: () => void,
) {
  const { story, state } = context;
  const { data } = story;
  const { act, copyComment, copyScript, reloadPage } = events;

  function buttonsView(model: Model | undefined, step: number, index: number) {
    return (model?.buttons || []).map((button) => {
      const adds = store.adding.has(`${keyOf(step, index)}:${button.action}`);
      return html`<button key=${button.action} data-draft-act=${button.action} title=${button.title} disabled=${adds} onClick=${() => act(step, index, button.action)}>${adds ? 'Adding…' : button.label}</button>`;
    });
  }

  /** One drafted comment, with its step and index: its state and buttons are what render() worked out for it. */
  function commentView(comment: DraftComment, step: number, index: number) {
    const key = keyOf(step, index);
    const model = store.models.get(key);
    const where = whereView(context, comment);
    const buttons = buttonsView(model, step, index);
    return html`<div class=${model?.classes || 'ou-comment'} data-n=${step} data-i=${index} hidden=${model?.hidden || false}><div class="ou-where"><span>${where}</span><span class="ou-cbtns">${buttons}<button class="ou-copy" onClick=${() => copyComment(step, index, comment.body)}>${store.copied.get(key) || 'Copy'}</button></span></div><pre>${comment.body}</pre><div class="ou-cstate" hidden=${!model?.line}>${model?.content ? lineView(context, model.content, reloadPage) : null}</div></div>`;
  }

  /** A chapter's drafted comments, under their heading (null with none). */
  function chapterCommentsView(chapter: Chapter) {
    const comments = (chapter.comments || []).map((comment, index) =>
      commentView(comment, state.n, index),
    );
    if (!comments.length) {
      return null;
    }
    return html`<div class="ou-drafts"><h2 class="ou-h">${context.commentsTitle} <span class="ou-draftsum">${store.summary}</span></h2><div class="ou-drafttoggles">${togglesView(context, store, render, copyScript)}</div>${comments}</div>`;
  }

  /** The Overview's list of every chapter's drafted comments, grouped by chapter, each with its chapter's actions. */
  function allCommentsView() {
    const groups = data.chapters
      .map((chapter, index) => ({ step: index + 1, chapter, comments: chapter.comments || [] }))
      .filter((group) => group.comments.length);
    const total = groups.reduce((sum, group) => sum + group.comments.length, 0);
    if (!total) {
      return null;
    }
    const items = groups.map((group) => {
      const name = capitalize(story.chapterName(group.step));
      const title = String(group.chapter.title || '').replace(/^Chapter \d+:\s*/, '');
      const comments = group.comments.map((comment, index) =>
        commentView(comment, group.step, index),
      );
      return html`<div class="ou-cgroup" data-group=${group.step}><h3 class="ou-cgh"><${LinkButton} data-goto=${group.step} onClick=${() => context.navigation.go(group.step)}>${name}</${LinkButton}>: ${title}</h3>${comments}</div>`;
    });
    const open = state.allCommentsOpen == null ? total <= ALL_COMMENTS_OPEN : state.allCommentsOpen;
    const onToggle = (event: Event) => {
      state.allCommentsOpen = (event.currentTarget as HTMLDetailsElement).open;
    };
    const heading = html`<h2 class="ou-h">${context.commentsTitle}: all chapters (${total}) <span class="ou-draftsum">${store.summary}</span></h2>`;
    return html`<${Section} class="ou-drafts ou-allc" open=${open} onToggle=${onToggle} summary=${heading}><div class="ou-drafttoggles">${togglesView(context, store, render, copyScript)}</div><pre class="ou-script" hidden=${!store.scriptText}>${store.scriptText}</pre>${items}</${Section}>`;
  }

  return { chapterCommentsView, allCommentsView };
}

export type DraftViews = ReturnType<typeof createDraftViews>;
