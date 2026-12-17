// A lit part is marked by a glyph, border and weight and in words for a screen reader, never by colour alone.
import { html } from '/assets/preact.mjs';
import type { StoryParts } from '@once-upon-a-diff/terms/parts';
import { plural } from '@once-upon-a-diff/terms/text';

const fileCount = (count: number | undefined) => (count === undefined ? '' : plural(count, 'file'));

/** The strip for the parts `touched` (ids). With `counts` (part id: files) it is the whole story's, and every group shows. Nothing touched: nothing drawn. */
export function PartsStrip(props: {
  parts: StoryParts;
  touched: readonly string[];
  counts?: Record<string, number>;
}) {
  const { parts, touched, counts } = props;
  if (!touched.length) {
    return null;
  }
  const lit = new Set(touched);
  const groups = parts.groups
    .map((group) => ({ group, items: parts.parts.filter((part) => part.group === group) }))
    .filter(({ items }) => items.length);
  const shown = counts
    ? groups
    : groups.filter(({ items }) => items.some((part) => lit.has(part.id)));
  const folded = counts ? [] : groups.filter((one) => !shown.includes(one));

  const cell = (part: StoryParts['parts'][number]) => {
    const active = lit.has(part.id);
    const count = counts && active ? counts[part.id] : undefined;
    const title = [part.note, fileCount(count)].filter(Boolean).join(' · ');
    return html`<li class=${active ? 'ou-ui-part ou-ui-part-on' : 'ou-ui-part'} title=${title || undefined}>
      <span aria-hidden="true">${active ? '●' : '○'} </span>${part.name}${
        active
          ? html`<span class="ou-ui-parts-sr"> touched${fileCount(count) && `, ${fileCount(count)}`}</span>`
          : null
      }${count === undefined ? null : html`<span class="ou-ui-part-count" aria-hidden="true"> ${count}</span>`}
    </li>`;
  };

  return html`<div class="ou-ui-parts" role="group" aria-label=${counts ? 'Parts this story touches' : 'Parts this chapter touches'}>
    ${shown.map(
      ({ group, items }) =>
        html`<div class="ou-ui-parts-row"><span class="ou-ui-parts-group">${group}</span><ul class="ou-ui-parts-list">${items.map(cell)}</ul></div>`,
    )}${
      folded.length
        ? html`<p class="ou-ui-parts-rest">Not touched: ${folded.map(({ group }) => group).join(', ')}</p>`
        : null
    }
  </div>`;
}
