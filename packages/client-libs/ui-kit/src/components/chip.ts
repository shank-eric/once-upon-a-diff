import { html } from '/assets/preact.mjs';
import { chipClass, type ChipLook } from './chip-class.ts';

export type { ChipTone } from './chip-class.ts';
export type ChipMark = 'ok' | 'plain' | 'warn' | 'bad';

const MARK: Record<ChipMark, string> = { ok: '✓ ', plain: '', warn: '! ', bad: '! ' };

/** `as` makes a button, never a link: a link would need its own underline and colour rules. */
export function Chip(
  props: ChipLook & { as?: 'span' | 'button'; mark?: ChipMark; children?: unknown } & Record<
      string,
      unknown
    >,
) {
  const {
    as: element = 'span',
    mark,
    children,
    tone,
    tint,
    strong,
    size,
    class: extra,
    ...rest
  } = props;
  const className = chipClass({ tone, tint, strong, size, class: extra });
  const body = mark === undefined ? children : html`${MARK[mark]}${children}`;
  if (element === 'button') {
    return html`<button type="button" ...${rest} class=${className}>${body}</button>`;
  }
  return html`<span ...${rest} class=${className}>${body}</span>`;
}

/** A wrapping row of chips: a plain text, or a text with its mark. `class` is added to the row's own. */
export function Chips(props: {
  items: readonly (string | { text: string; mark: ChipMark })[];
  class?: string;
}) {
  const { items, class: extra } = props;
  return html`<div class=${extra ? `ou-ui-chips ${extra}` : 'ou-ui-chips'}>${items.map((item) =>
    typeof item === 'string'
      ? html`<${Chip}>${item}</${Chip}>`
      : html`<${Chip} mark=${item.mark}>${item.text}</${Chip}>`,
  )}</div>`;
}
