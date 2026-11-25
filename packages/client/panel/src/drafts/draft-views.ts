/*
 * How the drafted comments are drawn: each comment with its state line and buttons, a chapter's list, the Overview's list of
 * all of them, and the toggles under the title. All of it is read from the draft store, which draft-model.ts filled in the one
 * render() pass, so a count and the rows it counts agree. The buttons call what draft-events.ts does.
 */
import { html } from '/assets/preact.mjs';
import { Section } from '../components/section.ts';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import { capitalize, shortSha } from '@once-upon-a-diff/terms/text';
import { keyOf, type DraftStore, type Line } from './draft-store.ts';
import type { DraftEvents } from './draft-events.ts';
import type { PanelContext } from '../host/context.ts';
import type { Chapter, DraftComment, DraftFix } from '@once-upon-a-diff/contracts/types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import { toSide } from '@once-upon-a-diff/terms/line-refs';

const ALL_COMMENTS_OPEN = 4; // more drafts than this and the Overview's list starts folded
const SCRIPT_TITLE =
  'Copies a shell script that puts these line drafts into one pending review with gh api. It only copies: ' +
  'nothing is posted until you run it, and the review stays unsubmitted until you submit it on GitHub.';

export function createDraftViews(
  context: PanelContext,
  store: DraftStore,
  events: Pick<DraftEvents, 'act' | 'copyComment' | 'copyScript' | 'reloadPage'>,
  render: () => void,
) {
  const { story, state } = context;
  const { data } = story;
  const { act, copyComment, copyScript, reloadPage } = events;

  const githubLink = (url: string) =>
    html` · <a href=${url} target="_blank" rel="noopener noreferrer">view on GitHub</a>`;

  /** How far a draft's fix-before-push note has got: sent to a session, fixed in a commit, or ticked done. */
  function fixProgress(fix: DraftFix) {
    if (fix.state === 'fixed') {
      return html` · <span class="ou-ok">fixed in ${shortSha(fix.sha)} ✓</span>`;
    }
    if (fix.state === 'sent') {
      return html` · sent to ${fix.sent_to || 'the next Claude session'}`;
    }
    return fix.done ? html` · <span class="ou-ok">done ✓</span>` : null;
  }

  const lineJump = (rel: string, side: Side | undefined, line: number | string) =>
    html`<${LinkButton} ...${context.refs.jumpProps(rel, { side: toSide(side), start: Number(line), end: Number(line) })}>Jump to line ${line}</${LinkButton}>`;

  /** What a comment's state line says. */
  function lineView(line: Line) {
    switch (line.kind) {
      case 'dismissed':
        return "Dismissed. It won't be suggested again for this PR.";
      case 'fix': {
        const fix = line.fix;
        return html`<span class="ou-pend">In fix before push</span>${fixProgress(fix)} · ${lineJump(fix.path, fix.side, fix.line)}`;
      }
      case 'posted':
        return html`<span class="ou-ok">Posted ✓</span>${line.link && githubLink(line.link)}`;
      case 'pending':
        return html`<span class="ou-pend">In your pending review</span>, not submitted yet${line.link && githubLink(line.link)}`;
      case 'added': {
        const jump = line.rel && html` · ${lineJump(line.rel, line.side, line.line)}`;
        const reload = line.reload
          ? html` <${LinkButton} data-draft-reload="" title="Reloads this page. The panel stays on this chapter." onClick=${reloadPage}>Reload page</${LinkButton}>`
          : null;
        return html`<span class="ou-pend">In your pending review</span>, on ${line.path} line ${line.line}${jump}${line.link && githubLink(line.link)}<span class="ou-cnote">GitHub shows it after a reload.${reload}</span>`;
      }
      case 'unmapped':
        return html`<span class="ou-cstale">Kept from before the rebuild, but its line isn't in the diff any more. Check where it belongs before posting it.</span>`;
      case 'stale':
        return html`<span class="ou-cstale">May be out of date: a newer commit changed this line after you read the chapter.</span>`;
      case 'carried':
        return html`<span class="ou-cdraft">Draft</span>, kept from before the rebuild`;
      case 'notposted':
        return html`<span class="ou-cdraft">Draft</span>, not posted`;
      case 'error':
        return html`<span class="ou-cerr">${line.error}</span>`;
    }
  }

  /** One drafted comment, with its step and index: its state and buttons are what render() worked out for it. */
  function commentView(comment: DraftComment, step: number, index: number) {
    const key = keyOf(step, index);
    const model = store.models.get(key);
    const general = !comment.line || /^\(/.test(comment.path || '');
    const rel = general ? null : context.refs.fileOf(comment.path);
    let name;
    if (rel) {
      const line = {
        side: toSide(comment.side),
        start: comment.line,
        end: comment.line,
      };
      name = html`<code ...${context.refs.jumpProps(rel, line)}>${comment.path}:${comment.line}</code>`;
    } else {
      name = html`<code>${comment.path}${!general && `:${comment.line}`}</code>`;
    }
    const where = general ? 'General PR comment' : html`On ${name}`;
    const buttons = (model?.buttons || []).map((button) => {
      const adds = store.adding.has(`${key}:${button.action}`);
      return html`<button key=${button.action} data-draft-act=${button.action} title=${button.title} disabled=${adds} onClick=${() => act(step, index, button.action)}>${adds ? 'Adding…' : button.label}</button>`;
    });
    return html`<div class=${model?.classes || 'ou-comment'} data-n=${step} data-i=${index} hidden=${model?.hidden || false}><div class="ou-where"><span>${where}</span><span class="ou-cbtns">${buttons}<button class="ou-copy" onClick=${() => copyComment(step, index, comment.body)}>${store.copied.get(key) || 'Copy'}</button></span></div><pre>${comment.body}</pre><div class="ou-cstate" hidden=${!model?.line}>${model?.content ? lineView(model.content) : null}</div></div>`;
  }

  /** The Copy as gh script, Show/Hide posted and dismissed buttons and the load error, in a row. */
  function togglesView() {
    const { toggles } = store;
    if (!toggles) {
      return null;
    }
    const items: unknown[] = [];
    if (toggles.script) {
      items.push(
        html`<${LinkButton} data-draft-script="" title=${SCRIPT_TITLE} onClick=${copyScript}>${store.copied.get('script') || `Copy as gh script (${toggles.script})`}</${LinkButton}>`,
      );
    }
    if (toggles.posted > 0) {
      items.push(showToggle('showPosted', 'posted', toggles.posted));
    }
    if (toggles.dismissed > 0) {
      items.push(showToggle('showDismissed', 'dismissed', toggles.dismissed));
    }
    if (toggles.loadError) {
      items.push(
        html`<span class="ou-why" title=${toggles.loadError}>Couldn't check GitHub for posted comments.</span>`,
      );
    }
    return items.flatMap((item, i) => (i > 0 ? [' ', item] : [item]));
  }

  const showToggle = (key: 'showPosted' | 'showDismissed', word: string, count: number) =>
    html`<${LinkButton} data-draft-show=${key} onClick=${() => {
      state[key] = !state[key];
      context.saveState();
      render();
    }}>${state[key] ? 'Hide' : 'Show'} ${word} (${count})</${LinkButton}>`;

  /** A chapter's drafted comments, under their heading (null with none). */
  function chapterCommentsView(chapter: Chapter) {
    const comments = (chapter.comments || []).map((comment, index) =>
      commentView(comment, state.n, index),
    );
    if (!comments.length) {
      return null;
    }
    return html`<div class="ou-drafts"><h2 class="ou-h">${context.commentsTitle} <span class="ou-draftsum">${store.summary}</span></h2><div class="ou-drafttoggles">${togglesView()}</div>${comments}</div>`;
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
    return html`<${Section} class="ou-drafts ou-allc" open=${open} onToggle=${onToggle} summary=${heading}><div class="ou-drafttoggles">${togglesView()}</div><pre class="ou-script" hidden=${!store.scriptText}>${store.scriptText}</pre>${items}</${Section}>`;
  }

  // ---------- the bridge's rows

  return { chapterCommentsView, allCommentsView };
}

export type DraftViews = ReturnType<typeof createDraftViews>;
