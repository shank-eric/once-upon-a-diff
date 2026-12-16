/*
 * What a drafted comment's state line says: dismissed, in fix before push, posted, in the pending review, a draft kept from
 * before a rebuild, or why it can't be posted.
 */
import { html } from '/assets/preact.mjs';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { toSide } from '@once-upon-a-diff/terms/line-refs';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { Line } from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftFix } from '@once-upon-a-diff/contracts/types';

const githubLink = (url: string) =>
  html` · <a href=${url} target="_blank" rel="noopener noreferrer">view on GitHub</a>`;

/** How far a draft's fix-before-push note has got: sent to a session, fixed in a commit, or ticked done. */
function fixProgress(fix: DraftFix) {
  if (fix.state === 'fixed') {
    return html` · <span class="ou-ok">fixed in ${shortSha(fix.sha)} ✓</span>`;
  }
  if (fix.state === 'sent') {
    return html` · sent to ${fix.sent_to || 'the next Claude session'}`;
  }
  return fix.done ? html` · <span class="ou-ok">done ✓</span>` : null;
}

const lineJump = (
  context: PanelContext,
  rel: string,
  side: Side | undefined,
  line: number | string,
) =>
  html`<${LinkButton} ...${context.refs.jumpProps(rel, { side: toSide(side), start: Number(line), end: Number(line) })}>Jump to line ${line}</${LinkButton}>`;

type LineOf<K extends Line['kind']> = Extract<Line, { kind: K }>;

function addedView(context: PanelContext, line: LineOf<'added'>, reloadPage: () => void) {
  const jump = line.rel && html` · ${lineJump(context, line.rel, line.side, line.line)}`;
  const reload = line.reload
    ? html` <${LinkButton} data-draft-reload="" title="Reloads this page. The panel stays on this chapter." onClick=${reloadPage}>Reload page</${LinkButton}>`
    : null;
  return html`<span class="ou-pend">In your pending review</span>, on ${line.path} line ${line.line}${jump}${line.link && githubLink(line.link)}<span class="ou-cnote">GitHub shows it after a reload.${reload}</span>`;
}

function draftNoteView(line: LineOf<'unmapped' | 'stale' | 'carried' | 'notposted' | 'error'>) {
  switch (line.kind) {
    case 'unmapped':
      return html`<span class="ou-cstale">Kept from before the rebuild, but its line isn't in the diff any more. Check where it belongs before posting it.</span>`;
    case 'stale':
      return html`<span class="ou-cstale">May be out of date: a newer commit changed this line after you read the chapter.</span>`;
    case 'carried':
      return html`<span class="ou-cdraft">Draft</span>, kept from before the rebuild`;
    case 'notposted':
      return html`<span class="ou-cdraft">Draft</span>, not posted`;
    case 'error':
      return html`<span class="ou-cerr">${line.error}</span>`;
  }
}

/** What a comment's state line says. */
export function lineView(context: PanelContext, line: Line, reloadPage: () => void) {
  switch (line.kind) {
    case 'dismissed':
      return "Dismissed. It won't be suggested again for this PR.";
    case 'fix': {
      const fix = line.fix;
      return html`<span class="ou-pend">In fix before push</span>${fixProgress(fix)} · ${lineJump(context, fix.path, fix.side, fix.line)}`;
    }
    case 'posted':
      return html`<span class="ou-ok">Posted ✓</span>${line.link && githubLink(line.link)}`;
    case 'pending':
      return html`<span class="ou-pend">In your pending review</span>, not submitted yet${line.link && githubLink(line.link)}`;
    case 'added':
      return addedView(context, line, reloadPage);
    default:
      return draftNoteView(line);
  }
}
