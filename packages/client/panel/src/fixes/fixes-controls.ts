/*
 * What the fix-before-push controls do: each change goes to the bridge one at a time, with its control off meanwhile, and the
 * part takes the bridge's answer.
 */
import { editDrafts } from './fixes-note.ts';
import type { FixActions, FixState } from './fixes-state.ts';
import type { PanelContext } from '../host/context.ts';
import type { FixesView } from '@once-upon-a-diff/contracts/types';

/** Runs one change one at a time, with its control (if it has one) off meanwhile, and says why it failed. */
async function runGuarded(
  {
    context,
    state,
    refresh,
  }: { context: PanelContext; state: FixState; refresh: () => Promise<boolean> },
  control: string | null,
  work: () => Promise<void>,
) {
  const { opts, shell } = context;
  if (!opts.fixes) {
    return;
  }
  if (state.busy) {
    shell.message('Still saving the last change. Try again in a moment.');
    return;
  }
  state.busy = true;
  state.busyKey = control;
  if (control) {
    shell.redraw();
  }
  try {
    await work();
  } catch (err) {
    shell.message(
      `Couldn't save that: ${err && (err as Error).message ? (err as Error).message : err}`,
    );
    await refresh();
  } finally {
    state.busy = false;
    state.busyKey = null;
    if (control) {
      shell.redraw();
    }
  }
}

export function createFixControls(
  context: PanelContext,
  state: FixState,
  part: { refresh: () => Promise<boolean>; take: (next: FixesView | null | undefined) => void },
) {
  const { opts, shell } = context;
  const { refresh, take } = part;
  const guarded = (control: string | null, work: () => Promise<void>) =>
    runGuarded({ context, state, refresh }, control, work);

  function edit(id: string) {
    state.editing = id;
    editDrafts.set(state.storyId, {
      id,
      text: state.view?.notes.find((note) => note.id === id)?.body ?? '',
    });
    shell.redraw();
  }

  function cancel() {
    state.editing = null;
    editDrafts.delete(state.storyId);
    shell.redraw();
  }

  function save(id: string, body: string) {
    return guarded(`save:${id}`, async () => {
      const text = body.trim();
      if (text) {
        await opts.fixes!.note(id, { body: text });
      }
      state.editing = null;
      editDrafts.delete(state.storyId);
      await refresh();
      shell.redraw();
    });
  }

  function removeNote(id: string) {
    return guarded(`remove:${id}`, async () => {
      await opts.fixes!.note(id, { delete: true });
      await refresh();
    });
  }

  function setAuto(ticked: boolean) {
    state.pendingAuto = ticked; // the box stays as it was ticked until the bridge answers
    return guarded('auto', async () => {
      take(await opts.fixes!.act({ action: 'auto', on: ticked }));
    });
  }

  function takeBack(request: string) {
    return guarded(`take_back:${request}`, async () => {
      take(await opts.fixes!.act({ action: 'take_back', request }));
    });
  }

  /** Hands every draft note to a Claude session as one request, and says where it went. */
  async function send() {
    const next = await opts.fixes!.act({ action: 'send' });
    shell.message(
      next.sent && next.sent.to
        ? `Sent to ${next.sent.to}. Its notes are locked until it reports back.`
        : 'Queued: the next Claude session that takes fix requests for this story gets it.',
    );
    take(next);
  }

  /** Send, from outside the panel's own buttons (the local page's top bar): the same request, the same message. */
  const sendNotes = () => guarded(null, send);

  const actions: FixActions = {
    edit,
    cancel,
    save,
    removeNote,
    send: () => guarded('send', send),
    setAuto,
    takeBack,
  };

  return { actions, sendNotes };
}
