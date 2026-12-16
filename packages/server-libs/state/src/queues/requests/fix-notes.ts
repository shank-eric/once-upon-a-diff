/** The reviewer's notes on a story: a note added, changed or deleted, and the story's Auto-send setting. */
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import type { FixRequest } from '@once-upon-a-diff/contracts/files/schemas';
import type { LocalNote } from '@once-upon-a-diff/contracts/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { toSide } from '@once-upon-a-diff/terms/line-refs';
import { fixState } from '@once-upon-a-diff/terms/fix-notes';
import type { Inbox } from './inbox.ts';
import { sendNotes } from './fix-send.ts';
import { failure, locked, readNotes, saveNotes, syncNotes, type NoteStory } from './fix-store.ts';

/** The longest a note's text can be. */
export const MAX_NOTE_BODY = 8000;

/** The story's Auto-send setting: each note is sent as it's added. Off unless the reviewer turned it on. */
export const autoSendOf = (store: StoryStore, story: string): boolean =>
  !!(store.readState<{ auto_send?: boolean }>(story, 'fix-settings.json', {}) || {}).auto_send;
export function setAutoSend(store: StoryStore, story: string, enabled: unknown): boolean {
  store.writeState(story, 'fix-settings.json', {
    auto_send: !!enabled,
    at: new Date().toISOString(),
  });
  return !!enabled;
}

/** What the reviewer typed for a new note, and the inbox to tell about it. */
export interface NoteFields {
  path?: string | null;
  side?: unknown;
  line?: number | null;
  body?: string | null;
  draft?: string;
  chapter?: number | null;
  inbox?: Inbox | null;
}

/** A note as typed: its text and place trimmed to their limits. */
const newNote = (fields: Omit<NoteFields, 'inbox'>): LocalNote => ({
  id: newId('n'),
  at: new Date().toISOString(),
  path: String(fields.path || '').slice(0, 1000),
  side: toSide(fields.side),
  line: (fields.line ?? null) as number, // a note on a whole file has no line
  body: String(fields.body || '')
    .slice(0, MAX_NOTE_BODY)
    .trim(),
  done: false,
  ...(fields.draft ? { draft: fields.draft } : {}),
  ...(fields.chapter == null ? {} : { chapter: fields.chapter }),
});

/**
 * A new note on the story; it's sent at once when the story's Auto-send is on, unless it came from a drafted
 * comment. Returns {note, request}.
 */
export function addNote(
  home: string,
  store: StoryStore,
  story: NoteStory,
  { inbox = null, ...fields }: NoteFields,
) {
  const note = newNote(fields);
  locked(home, () => saveNotes(store, story.id, [...readNotes(store, story.id), note]));
  inbox?.append({
    type: 'note',
    ...story.ref,
    action: 'added',
    ...(note.draft ? { from_draft: true } : {}),
    note,
  });
  let request: FixRequest | null = null;
  // a note from a drafted comment is Claude's text from the PR, so it waits for the reviewer's own Send
  if (autoSendOf(store, story.id) && !note.draft) {
    request = sendNotes(home, store, story, { ids: [note.id], inbox });
  }
  const saved = readNotes(store, story.id).find((candidate) => candidate.id === note.id) || note;
  return { note: { ...saved, state: fixState(saved) }, request };
}

/** What the reviewer changed on a note, and the inbox to tell about it. */
export interface NoteChanges {
  delete?: unknown;
  body?: unknown;
  done?: unknown;
  inbox?: Inbox | null;
}

/** The new text of a note, when the change carries some. */
const typedBody = (changes: Omit<NoteChanges, 'inbox'>): string =>
  typeof changes.body === 'string' ? changes.body.trim() : '';

/** A sent or fixed note can't be edited or deleted: only ticked done. */
function checkEditable(note: LocalNote): void {
  if (fixState(note) === 'draft') {
    return;
  }
  const why =
    fixState(note) === 'sent'
      ? `it's with ${note.sent!.to || 'a Claude session'}; take the request back to change it`
      : 'it was fixed already';
  throw failure(409, `that note can't be changed now: ${why}`);
}

/** Changes one note: done, its text, or deleting it. A sent note can only be ticked done. */
export function updateNote(
  store: StoryStore,
  story: NoteStory,
  noteId: string,
  { inbox = null, ...changes }: NoteChanges,
) {
  return locked(store.home, () => {
    const notes = syncNotes(store.home, store, story.id);
    const index = notes.findIndex((note) => note.id === noteId);
    if (index < 0) {
      throw failure(404, 'no such note');
    }
    const note = notes[index];
    if (changes.delete || typedBody(changes)) {
      checkEditable(note);
    }
    if (changes.delete) {
      notes.splice(index, 1);
      saveNotes(store, story.id, notes);
      inbox?.append({ type: 'note', ...story.ref, action: 'deleted', note });
      return { deleted: note.id };
    }
    if ('done' in changes) {
      note.done = !!changes.done;
    }
    if (typedBody(changes)) {
      note.body = typedBody(changes).slice(0, MAX_NOTE_BODY);
    }
    note.updated_at = new Date().toISOString();
    saveNotes(store, story.id, notes);
    inbox?.append({ type: 'note', ...story.ref, action: 'updated', note });
    return { ...note, state: fixState(note) };
  });
}
