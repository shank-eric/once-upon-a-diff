import { html } from '/assets/preact.mjs';
import { ActionButton } from './action-button.ts';
import { CopyButton } from './copy-button.ts';

export function ListenLine(props: { line: string; onQueue?: () => Promise<unknown> }) {
  const { line, onQueue } = props;
  return html`<span class="ou-startline"><code>${line}</code> <${CopyButton} text=${line} title="Copy this line" onFailed=${() => 'Select and copy it'}>Copy</${CopyButton}>${
    onQueue &&
    html` <${ActionButton} title="The next message you send in a Claude Code session in that checkout starts it (needs once-upon install-hooks)" onClick=${onQueue}>Queue for my next message</${ActionButton}>`
  }</span>`;
}
