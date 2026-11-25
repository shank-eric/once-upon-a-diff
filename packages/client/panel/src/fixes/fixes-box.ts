/*
 * Fix before push's box: the heading with its counts, Send, Auto-send and Take back, and the notes.
 */
import { html } from '/assets/preact.mjs';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import { plural } from '@once-upon-a-diff/terms/text';
import { fixSummary, takesNotes } from './fixes.ts';
import type { FixSummary } from './fixes.ts';
import { noteView } from './fixes-note.ts';
import type { FixActions, FixState } from './fixes-state.ts';
import type { PanelContext } from '../host/context.ts';
import type { FixNote } from '@once-upon-a-diff/contracts/types';

const AUTO_TITLE =
  'Sends each note to the Claude session as soon as it is added, instead of waiting for Send. Kept for this story. ' +
  'A note from a drafted comment waits for Send, since Claude wrote it from the PR.';
const SEND_TITLE =
  'Hands every draft note to the Claude session as one request: it makes one change for them, commits it ' +
  'as your repo rules say and never pushes. Sent notes are locked until it reports back.';
const TAKE_BACK_TITLE = 'Brings these notes back as drafts, to edit or send again';

/** The notes this step lists: every one on the Overview, else the ones on the chapter's files. */
function shownNotes(context: PanelContext, state: FixState): FixNote[] {
  const { view } = state;
  if (!view) {
    return [];
  }
  if (!context.state.n) {
    return view.notes;
  }
  const files = context.inChapter();
  return view.notes.filter((note) => files.has(note.path));
}

/** Send, Auto-send, and Take back for each request still with a session. */
function toolsView(state: FixState, actions: FixActions, summary: FixSummary) {
  const { view } = state;
  const off = (control: string) => state.busyKey === control;
  // drawn only with the bridge's view
  const send =
    summary.send &&
    html`<button data-fix-act="send" title=${SEND_TITLE} disabled=${off('send')} onClick=${actions.send}>${summary.send}</button>`;
  const ticked = off('auto') ? state.pendingAuto : !!view!.auto_send;
  const auto = html`<label class="ou-fixauto" title=${AUTO_TITLE}><input type="checkbox" data-fix-act="auto" checked=${ticked} disabled=${off('auto')} onClick=${(event: Event) => actions.setAuto((event.currentTarget as HTMLInputElement).checked)} /> Auto-send</label>`;
  const takeBack = view!.requests
    .filter((request) => request.status === 'pending')
    .map((request) => {
      const notes = plural(request.notes.length, 'note');
      const sentTo = request.claimed_by || request.to || 'the next session';
      return html` <${LinkButton} data-fix-act="take_back" data-request=${request.id} title=${TAKE_BACK_TITLE} disabled=${off(`take_back:${request.id}`)} onClick=${() => actions.takeBack(request.id)}>Take back the ${notes} sent to ${sentTo}</${LinkButton}>`;
    });
  const nobody =
    summary.send &&
    !view!.to &&
    html`<div class="ou-quiet">No Claude session takes fix requests for this story yet: a send waits for the next one.</div>`;
  return html`<div class="ou-fixtools">${send}${auto}${takeBack}</div>${nobody}`;
}

/** The box's content: the heading with its counts, the tools, the notes. Nothing before the bridge's view, or with no notes and no Auto-send. */
export function boxView(context: PanelContext, state: FixState, actions: FixActions) {
  const { view } = state;
  const canAdd = () => takesNotes(view);
  if (!view || (!view.notes.length && !(view.auto_send && canAdd()))) {
    return null;
  }
  const summary = fixSummary(view);
  const notes = shownNotes(context, state);
  const elsewhere = view.notes.length - notes.length;
  const more =
    elsewhere > 0 &&
    html`<div class="ou-quiet">${plural(elsewhere, 'more note')} on other chapters' files (all on the Overview).</div>`;
  const counts = summary.counts && `(${summary.counts})`;
  return html`<h2 class="ou-h">Fix before push (${view.notes.length}) <span class="ou-draftsum">${counts}</span></h2>${canAdd() && toolsView(state, actions, summary)}${notes.map((note) => noteView(context, state, actions, note))}${more}`;
}
