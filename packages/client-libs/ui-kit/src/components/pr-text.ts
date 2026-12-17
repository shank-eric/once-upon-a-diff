// The text is also in read-only fields, so a page the clipboard refuses still has it to select.
import { html } from '/assets/preact.mjs';
import { CopyButton } from './copy-button.ts';

export function PrText(props: { title: string; body: string }) {
  const { title, body } = props;
  const failed = () => "Couldn't copy";
  return html`<div class="ou-ui-pr-text" data-pr-text>
    <div class="ou-ui-pr-text-buttons">
      <${CopyButton} text=${title} onFailed=${failed} attrs=${{ 'data-pr-text-title': true }}>Copy title</${CopyButton}>
      <${CopyButton} text=${body} onFailed=${failed} attrs=${{ 'data-pr-text-body': true }}>Copy body</${CopyButton}>
    </div>
    <input class="ou-ui-pr-text-title" readonly value=${title} aria-label="PR title" />
    <textarea class="ou-ui-pr-text-body" readonly rows="8" aria-label="PR body" value=${body}></textarea>
  </div>`;
}
