/*
 * The Copy as gh script, Show/Hide posted and dismissed buttons and the load error under the comments' heading, in a row.
 */
import { html } from '/assets/preact.mjs';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import type { DraftStore } from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';

const SCRIPT_TITLE =
  'Copies a shell script that puts these line drafts into one pending review with gh api. It only copies: ' +
  'nothing is posted until you run it, and the review stays unsubmitted until you submit it on GitHub.';

/** The Copy as gh script, Show/Hide posted and dismissed buttons and the load error, in a row. */
export function togglesView(
  context: PanelContext,
  store: DraftStore,
  render: () => void,
  copyScript: () => void,
) {
  const { state } = context;
  const showToggle = (key: 'showPosted' | 'showDismissed', word: string, count: number) =>
    html`<${LinkButton} data-draft-show=${key} onClick=${() => {
      state[key] = !state[key];
      context.saveState();
      render();
    }}>${state[key] ? 'Hide' : 'Show'} ${word} (${count})</${LinkButton}>`;

  const { toggles } = store;
  if (!toggles) {
    return null;
  }
  const items: unknown[] = [];
  if (toggles.script) {
    items.push(
      html`<${LinkButton} data-draft-script="" title=${SCRIPT_TITLE} onClick=${copyScript}>${store.copied.get('script') || `Copy as gh script (${toggles.script})`}</${LinkButton}>`,
    );
  }
  if (toggles.posted > 0) {
    items.push(showToggle('showPosted', 'posted', toggles.posted));
  }
  if (toggles.dismissed > 0) {
    items.push(showToggle('showDismissed', 'dismissed', toggles.dismissed));
  }
  if (toggles.loadError) {
    items.push(
      html`<span class="ou-why" title=${toggles.loadError}>Couldn't check GitHub for posted comments.</span>`,
    );
  }
  return items.flatMap((item, i) => (i > 0 ? [' ', item] : [item]));
}
