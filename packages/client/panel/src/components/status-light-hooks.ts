/*
 * The hooks that make the buttons in a hint or who line what they are: Start listening, its note and its chooser, and show details.
 * `slot()` is the state of the one a button belongs to.
 */
import { h as preactH, html } from '/assets/preact.mjs';
import { CopyButton } from '@once-upon-a-diff/ui-kit/components/copy-button';
import { idleFor } from '@once-upon-a-diff/ui-kit/listen';
import { clickStart, queue, typeInto } from './status-light-listen.ts';
import type { ListenUi } from './status-light-listen.ts';
import type { LightState } from './status-light-state.ts';
import type { PanelContext } from '../host/context.ts';
import type { StatusLightHealth } from './status-light.ts';
import type { ListenTarget } from '@once-upon-a-diff/contracts/types';
import type { MarkupHooks, VNode } from '@once-upon-a-diff/ui-kit/parse-markup';

const node = (tag: string, props: Record<string, unknown>, child?: unknown) =>
  preactH(tag, props, child as string) as VNode;

/** The hooks that make the buttons in a hint or who line what they are: `slot()` is the state of the one it belongs to. */
export function hooksFor(
  context: PanelContext,
  state: LightState,
  slot: () => ListenUi,
  target: () => ListenTarget,
): MarkupHooks {
  const { shell } = context;
  return {
    element(tag, props, source) {
      const classes = String(props.class || '');
      if (tag === 'button' && /\bou-start(listen|story)\b/.test(classes)) {
        const own = slot();
        return node(
          'button',
          {
            ...props,
            disabled: own.busy,
            onClick: () =>
              clickStart(context, own, {
                target: target(),
                where: state.health as StatusLightHealth,
              }),
          },
          own.label ?? source.textContent,
        );
      }
      if (tag === 'div' && classes.includes('ou-startnote')) {
        const own = slot();
        const chooser =
          own.picking &&
          html`<span class="ou-startpick">Type into which session? ${own.picking.map((session) => {
            const idle = idleFor(session.since);
            return html`<button type="button" title=${`Types the listen line into “${session.title}” and presses Enter`} onClick=${() => void typeInto(context, own, { session, target: target(), where: state.health as StatusLightHealth })}>${idle ? `${session.title} · ${idle}` : session.title}</button>${' '}`;
          })}</span>`;
        const byHand =
          own.line &&
          html` <span class="ou-startline"><code>${own.line}</code> <${CopyButton} text=${own.line} title="Copy this line">Copy<//>${own.queueable && html` <button type="button" title="The next message you send in a Claude Code session in that checkout starts it (needs once-upon install-hooks)" onClick=${() => void queue(context, own, { target: target(), where: state.health as StatusLightHealth })}>Queue for my next message</button>`}</span>`;
        return node(
          'div',
          { ...props, hidden: own.folded },
          chooser || (byHand ? html`${own.text}${byHand}` : own.text),
        );
      }
      if (tag === 'button' && classes.includes('ou-promptmore')) {
        return node(
          'button',
          {
            ...props,
            'aria-expanded': String(state.detailsOpen),
            onClick: () => {
              state.detailsOpen = !state.detailsOpen;
              shell.redraw();
            },
          },
          state.detailsOpen ? 'hide details' : 'show details',
        );
      }
      if (tag === 'pre' && classes.includes('ou-promptlong')) {
        props.hidden = !state.detailsOpen;
      }
    },
  };
}
