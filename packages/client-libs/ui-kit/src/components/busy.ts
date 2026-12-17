import { html } from '/assets/preact.mjs';

export function Busy(props: { children?: unknown }) {
  return html`<span class="ou-ui-busy" role="status"><span class="ou-ui-spin" aria-hidden="true"></span>${props.children}</span>`;
}
