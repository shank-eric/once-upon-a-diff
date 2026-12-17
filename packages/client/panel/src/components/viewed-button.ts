// No Preact here, so the pure helpers that name it stay loadable in Node.
import { html as markup } from '@once-upon-a-diff/terms/html';

/** `short` is the lower-case one beside a mention. */
export function markViewedButton(rel: string, short?: boolean) {
  const label = short ? 'mark viewed' : 'Mark viewed';
  return markup`<button type="button" class="ou-mark ou-st-mark" data-mark-for="${rel}"${short && markup` data-mark-short="1"`} title="Tick ${rel}'s Viewed checkbox">${label}</button>`;
}
