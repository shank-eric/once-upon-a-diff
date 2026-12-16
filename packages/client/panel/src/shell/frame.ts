/*
 * The toolbar, the note under it, the body, and the questions dock: all of the panel, drawn from the parts' data.
 */
import { Fragment, html } from '/assets/preact.mjs';
import type { createDrag } from '@once-upon-a-diff/ui-kit/drag';
import type { PanelContext } from '../host/context.ts';

/** What the frame's controls call, and the message line's text now. */
export interface FrameActions {
  drag: ReturnType<typeof createDrag>;
  toggleCollapsed: () => void;
  close: () => void;
  messageText: () => string;
}

function barView(context: PanelContext, actions: FrameActions) {
  const { state } = context;
  const { toggleCollapsed, close } = actions;
  const chapter = context.chapter();
  const title = chapter ? chapter.title : `Overview: ${context.story.data.pr.title || ''}`;
  const lastStep = context.steps().length;
  const withBody = !!context.body?.ready();
  return html`<div class="ou-bar">
      ${context.statusLight ? context.statusLight.lightView() : null}
      <button class="ou-toggle" title="Collapse or expand the story panel" onClick=${toggleCollapsed}>${state.collapsed ? 'Show story' : 'Hide story'}</button>
      <button class="ou-prev" title="Previous step" disabled=${withBody && state.n === 0} onClick=${() => {
        context.count('panel.step.prev');
        context.navigation.go(state.n - 1);
      }}>← Prev</button>
      <span class="ou-title" title=${withBody ? title : undefined}>${withBody ? title : null}</span>
      <button class="ou-next" title="Next step" disabled=${withBody && state.n === lastStep} onClick=${() => {
        context.count('panel.step.next');
        context.navigation.go(state.n + 1);
      }}>Next →</button>
      <button class="ou-close" title="Remove the overlay and show every file" onClick=${close}>×</button>
    </div>`;
}

function noteView(context: PanelContext, actions: FrameActions) {
  return html`<div class="ou-note"><span class="ou-count-note">${context.filter ? context.filter.noteView() : null}</span>${context.statusLight ? context.statusLight.healthView() : null}${context.freshness ? context.freshness.view() : null}${context.rebuild ? context.rebuild.statusView() : null}<span class="ou-msg">${actions.messageText() || null}</span></div>`;
}

export function frameView(context: PanelContext, actions: FrameActions) {
  return html`<${Fragment}>
    <div class="ou-grip" title="Drag to resize" ...${actions.drag.handlers}></div>
    ${barView(context, actions)}
    ${noteView(context, actions)}
    <div class="ou-body">${context.body ? context.body.view() : null}</div>
    ${context.chatDock ? context.chatDock.view() : null}
  </${Fragment}>`;
}
