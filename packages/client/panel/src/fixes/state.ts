/*
 * What the fix-before-push part keeps between draws, and what its controls call.
 */
import type { FixesView } from '@once-upon-a-diff/contracts/types';

/** What the part keeps, which its views read. */
export interface FixState {
  view: FixesView | null; // the bridge's {notes, auto_send, to, requests}
  storyId: string;
  editing: string | null; // the id of the note whose text is being edited
  busy: boolean;
  busyKey: string | null; // the control a change in flight was started by (it is off meanwhile)
  pendingAuto: boolean; // what the Auto-send box was ticked to, until the bridge answers
}

/** What the controls call. */
export interface FixActions {
  edit(id: string): void;
  cancel(): void;
  save(id: string, body: string): Promise<void>;
  removeNote(id: string): Promise<void>;
  send(): Promise<void>;
  setAuto(ticked: boolean): Promise<void>;
  takeBack(request: string): Promise<void>;
}
