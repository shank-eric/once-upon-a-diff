/*
 * Fix before push, drawn: the heading with its counts, Send, Auto-send and Take back, and the notes with their editor (see fixes.ts
 * for what the notes are and the summary). Each control has its own handler; the one that is out is off meanwhile (`busyKey`). A
 * note being edited is a keyed component, so what is typed stays through a redraw and is lost on a step change, as it always was.
 */
import { editDrafts } from './fixes/note.ts';
import { createFixControls } from './fixes/controls.ts';
import { boxView } from './fixes/box.ts';
import { takesNotes } from './fixes/index.ts';
import type { FixState } from './fixes/state.ts';
import type { PanelContext } from '../host/context.ts';
import type { FixesView } from '@once-upon-a-diff/contracts/types';

export { editDrafts } from './fixes/note.ts';

export function createFixes(context: PanelContext) {
  const { opts, shell } = context;
  const storyId = String(context.story.data.id || '');
  const state: FixState = {
    view: null,
    storyId,
    editing: editDrafts.get(storyId)?.id ?? null,
    busy: false,
    busyKey: null,
    pendingAuto: false,
  };

  const canAdd = () => takesNotes(state.view);

  /** Takes the bridge's view, redraws, and tells the host (the local page re-places its notes) and the drafts. */
  function take(next: FixesView | null | undefined) {
    if (!next || !Array.isArray(next.notes)) {
      return;
    }
    const changed = JSON.stringify(next) !== JSON.stringify(state.view);
    state.view = next;
    if (!changed) {
      return;
    }
    shell.redraw();
    if (opts.fixes!.onChange) {
      opts.fixes!.onChange(state.view); // the bridge's view only comes through opts.fixes
    }
    context.drafts.refresh(true);
  }

  /** Looks at the bridge's fix view; true when it got an answer (so the pulse's counter waits for a good look). */
  async function refresh() {
    if (!opts.fixes) {
      return true;
    }
    try {
      const next = await opts.fixes.load();
      take(next);
      return !!next && Array.isArray(next.notes);
    } catch {
      return false; // the bridge may be down; the pulse's counter has not been answered, so the next tick looks again
    }
  }

  // ---------- what the controls do (each is on its own element)

  const { actions, sendNotes } = createFixControls(context, state, { refresh, take });

  refresh();

  return { view: () => boxView(context, state, actions), refresh, canAdd, sendNotes };
}
