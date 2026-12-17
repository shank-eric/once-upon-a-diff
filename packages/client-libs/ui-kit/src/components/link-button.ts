import { html } from '/assets/preact.mjs';

export function LinkButton({ children, ...rest }: { children?: unknown; [prop: string]: unknown }) {
  return html`<button class="ou-ui-linkish" ...${rest}>${children}</button>`;
}
