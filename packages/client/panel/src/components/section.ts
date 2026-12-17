import { html } from '/assets/preact.mjs';

export function Section(props: {
  class: string;
  open: boolean;
  onToggle: (event: Event) => void;
  /** What goes in the <summary>: the heading, and what sits beside it. */
  summary: unknown;
  children?: unknown;
}) {
  const { class: className, open, onToggle, summary, children } = props;
  return html`<details class=${className} open=${open} onToggle=${onToggle}><summary>${summary}</summary>${children}</details>`;
}
