import { html } from '/assets/preact.mjs';
import { CopyButton } from './copy-button.ts';

export function ListenLine(props: { line: string }) {
  const { line } = props;
  return html`<span class="ou-startline"><code>${line}</code> <${CopyButton} text=${line} title="Copy this line" onFailed=${() => 'Select and copy it'}>Copy</${CopyButton}></span>`;
}
