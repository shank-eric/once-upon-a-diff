/*
 * A fix-before-push note, drawn: where it is, its text or its editor, its buttons and where it has got.
 */
import { html, useLayoutEffect, useRef } from '/assets/preact.mjs';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { shortDateTime } from '@once-upon-a-diff/terms/time';
import { formatLineRef, toSide } from '@once-upon-a-diff/terms/line-refs';
import { takesNotes } from './index.ts';
import type { FixActions, FixState } from './state.ts';
import type { PanelContext } from '../host/context.ts';
import type { FixNote } from '@once-upon-a-diff/contracts/types';

/** The note being edited and its text so far, by story: kept across a remount of the panel (a story redraw), as the Ask box's text is. */
export const editDrafts = new Map<string, { id: string; text: string }>();

/** A note being edited: a textarea that takes focus when it appears and keeps what is typed, and Save and Cancel. */
function NoteEditor(props: {
  note: FixNote;
  text: string;
  keep(text: string): void;
  off: (control: string) => boolean;
  save(text: string): void;
  cancel(): void;
}) {
  const area = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    area.current?.focus(); // just opened (a redraw keeps the same editor, so it does not take focus again)
  }, []);
  const { note } = props;
  return html`<textarea class="ou-fixedit" rows="3" ref=${area} onInput=${() => props.keep(area.current ? area.current.value : '')}>${props.text}</textarea><div class="ou-fixeditbtns"><button data-fix-act="save" disabled=${props.off(`save:${note.id}`)} onClick=${() => props.save(area.current ? area.current.value : '')}>Save</button> <button data-fix-act="cancel" onClick=${props.cancel}>Cancel</button></div>`;
}

function placeView(context: PanelContext, note: FixNote) {
  const line = Number(note.line) > 0 ? note.line : null;
  const where = line ? formatLineRef(note.path, { side: note.side, start: line }) : note.path;
  const props = context.refs.jumpProps(
    note.path,
    line ? { side: toSide(note.side), start: line, end: line } : null,
  );
  return html`<code ...${props}>${where}</code>`;
}

function fixedView(note: FixNote) {
  const fixer = note.fixed!.by && ` by ${note.fixed!.by}`;
  return html`<span class="ou-ok">Fixed in ${shortSha(note.fixed!.sha)} ✓</span>${fixer}`;
}

function sentView(note: FixNote) {
  const sentTo = note.sent!.to || 'the next Claude session that listens';
  return html`<span class="ou-pend">Sent to ${sentTo}</span> · ${shortDateTime(note.sent!.at)}`;
}

function returnedView(returned: NonNullable<FixNote['returned']>) {
  const from = returned.sha && ` from ${shortSha(returned.sha)}`;
  return html`<span class="ou-cstale">Back${from}: ${returned.why || ''}</span>`;
}

/** Where the note has got, under its text. */
function stateView(state: FixState, note: FixNote) {
  const { view } = state;
  // a note is fixed when it has `fixed`, sent when it has `sent`
  if (note.state === 'fixed') {
    return fixedView(note);
  }
  if (note.state === 'sent') {
    return sentView(note);
  }
  if (note.returned) {
    return returnedView(note.returned);
  }
  const waits =
    note.draft &&
    view &&
    view.auto_send &&
    ': Auto-send leaves notes from drafted comments to Send';
  return html`<span class="ou-cdraft">Draft</span>, not sent${waits}`;
}

export function noteView(
  context: PanelContext,
  state: FixState,
  actions: FixActions,
  note: FixNote,
) {
  const { storyId, editing } = state;
  const off = (control: string) => state.busyKey === control;
  const canAdd = () => takesNotes(state.view);
  const draft = note.state === 'draft' && canAdd();
  const buttons =
    draft &&
    html`<button data-fix-act="edit" onClick=${() => actions.edit(note.id)}>Edit</button><button data-fix-act="remove" disabled=${off(`remove:${note.id}`)} onClick=${() => actions.removeNote(note.id)}>Remove</button>`;
  const text =
    draft && editing === note.id
      ? html`<${NoteEditor} note=${note} text=${editDrafts.get(storyId)?.text ?? note.body} keep=${(text: string) => editDrafts.set(storyId, { id: note.id, text })} off=${off} save=${(body: string) => actions.save(note.id, body)} cancel=${actions.cancel} />`
      : html`<pre>${note.body}</pre>`;
  const head = html`<div class="ou-where"><span>${placeView(context, note)}</span><span class="ou-cbtns">${buttons}</span></div>`;
  return html`<div key=${note.id} class=${`ou-comment ou-fixnote ou-fx-${note.state}`} data-note-id=${note.id}>${head}${text}<div class="ou-cstate">${stateView(state, note)}</div></div>`;
}
