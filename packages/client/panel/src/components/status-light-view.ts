/*
 * What the status light part draws: the light in the toolbar, the checks it opens, the hint over the Ask box and the line saying
 * who answers.
 */
import { html } from '/assets/preact.mjs';
import { parseMarkup } from '@once-upon-a-diff/ui-kit/parse-markup';
import { classOf, markOf } from './status-light.ts';
import type { LightState } from './status-light-state.ts';
import type { PanelContext } from '../host/context.ts';
import type { MarkupHooks } from '@once-upon-a-diff/ui-kit/parse-markup';

/** The light in the toolbar. */
export function lightView(context: PanelContext, state: LightState) {
  const { opts, shell } = context;
  return html`<button class="ou-light" title=${state.tooltip} aria-label="Connection status" aria-expanded=${String(state.healthOpen)} data-level=${state.level} hidden=${!opts.status} onClick=${() => {
    context.count('panel.light.open');
    state.healthOpen = !state.healthOpen;
    shell.redraw();
  }}><span class="ou-dot"></span></button>`;
}

/** The checks the light opens. */
export function healthView(state: LightState) {
  const { checks, healthOpen } = state;
  const rows = (checks || []).map((check) => {
    const fixText =
      check.fix &&
      check.fix.replace(
        /^In a Claude Code session, run as a background task: /,
        'In Claude Code, run as a background task: ',
      );
    const fix = fixText && html`<br /><span class="ou-why">${fixText}</span>`;
    return html`<li><span class=${classOf(check)}>${markOf(check)}</span> <b>${check.name}</b>: ${check.detail}${fix}</li>`;
  });
  return html`<div class="ou-health" hidden=${!healthOpen}>${checks ? html`<ul>${rows}</ul>` : null}</div>`;
}

/** The hint over the Ask box. */
export function hintView(state: LightState, hooks: MarkupHooks) {
  const { hintHidden, hintMarkup } = state;
  return html`<div class="ou-askhint" hidden=${hintHidden}>${hintMarkup === null ? null : parseMarkup(hintMarkup, hooks)}</div>`;
}

/** The line under the Ask box saying who answers. */
export function whoView(state: LightState, hooks: MarkupHooks) {
  const { whoHidden, whoMarkup } = state;
  return html`<div class="ou-askwho" hidden=${whoHidden}>${whoMarkup === null ? null : parseMarkup(whoMarkup, hooks)}</div>`;
}
