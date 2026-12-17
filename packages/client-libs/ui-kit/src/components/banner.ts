import { html } from '/assets/preact.mjs';

export type BannerTone = 'accent' | 'warn' | 'muted';

export function Banner({
  tone,
  class: extra,
  children,
  ...rest
}: {
  tone: BannerTone;
  class?: string;
  children?: unknown;
  [prop: string]: unknown;
}) {
  const classes = `ou-ui-banner ou-ui-banner-${tone}`;
  return html`<div class=${extra ? `${classes} ${extra}` : classes} ...${rest}>${children}</div>`;
}
