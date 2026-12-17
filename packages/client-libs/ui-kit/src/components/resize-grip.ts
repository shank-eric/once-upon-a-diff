import { html } from '/assets/preact.mjs';
import type { createDrag } from '../drag.ts';

export function ResizeGrip(props: {
  drag: ReturnType<typeof createDrag>;
  class: string;
  label: string;
  orientation: 'vertical' | 'horizontal';
  /** The least the panel can be: the separator's aria-valuemin. */
  min: number;
  title: string;
  onKeyDown?: (event: KeyboardEvent) => void;
  gripRef?: { current: HTMLElement | null };
}) {
  const { drag, class: className, label, orientation, min, title, onKeyDown, gripRef } = props;
  return html`<div class=${className} ref=${gripRef} role="separator" aria-orientation=${orientation} aria-label=${label} aria-valuemin=${min} tabindex="0"
    title=${title} ...${drag.handlers} onKeyDown=${onKeyDown}></div>`;
}
