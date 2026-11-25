/*
 * Start listening (the flow wireStartListening has, over state instead of nodes): each button has a ListenUi, which says what its
 * note shows now, and these steps change it and have the panel draw again.
 */
import {
  failedNote,
  lineFor,
  listenPlan,
  noSessionNote,
  queuedNote,
  typedNote,
} from '@once-upon-a-diff/ui-kit/listen';
import type { PanelContext } from '../host/context.ts';
import type { StatusLightHealth } from './status-light.ts';
import type { ListenSession, ListenTarget } from '@once-upon-a-diff/contracts/types';
import type { ListenOffer } from '@once-upon-a-diff/ui-kit/listen';

/** One Start listening button, with its note: what it says now, and whether it is busy. */
export interface ListenUi {
  busy: boolean;
  /** the button's words while it works (null: its own) */
  label: string | null;
  /** the note under it, and the sessions to choose from when it is asking which */
  text: string;
  picking: ListenSession[] | null;
  folded: boolean;
  /** with no session to type into: the line to run by hand (Copy beside it), and whether Queue is offered */
  line: string | null;
  queueable: boolean;
}
export const freshListenUi = (): ListenUi => ({
  busy: false,
  label: null,
  text: '',
  picking: null,
  folded: true,
  line: null,
  queueable: false,
});

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function say(context: PanelContext, slot: ListenUi, text: string) {
  const { shell } = context;
  slot.text = text;
  slot.line = null;
  slot.picking = null;
  slot.folded = !text;
  shell.redraw();
}
function rest(context: PanelContext, slot: ListenUi) {
  const { shell } = context;
  slot.busy = false;
  slot.label = null;
  shell.redraw();
}
export async function typeInto(
  context: PanelContext,
  slot: ListenUi,
  pick: { session: ListenSession; target: ListenTarget; where: StatusLightHealth },
) {
  const { opts, shell } = context;
  const { session, target, where } = pick;
  slot.text = `Typing into “${session.title}”…`;
  slot.line = null;
  slot.picking = null;
  slot.busy = true;
  shell.redraw();
  try {
    await opts.listen!.start(session.id, target);
    say(context, slot, typedNote(session.title, target, where.repo));
  } catch (err) {
    say(context, slot, failedNote(message(err)));
  }
  rest(context, slot);
}
export async function queue(
  context: PanelContext,
  slot: ListenUi,
  pick: { target: ListenTarget; where: StatusLightHealth },
) {
  const { opts } = context;
  const { target, where } = pick;
  try {
    await opts.listen!.queue!(target);
    say(context, slot, queuedNote(where.checkout, where.repo));
  } catch (err) {
    say(context, slot, failedNote(message(err)));
  }
}
export async function clickStart(
  context: PanelContext,
  slot: ListenUi,
  pick: { target: ListenTarget; where: StatusLightHealth },
) {
  const { opts, shell } = context;
  const { target, where } = pick;
  if (slot.busy) {
    return;
  }
  if (slot.picking) {
    say(context, slot, '');
    return;
  }
  slot.busy = true;
  slot.label = 'Looking…';
  shell.redraw();
  let offer: ListenOffer;
  try {
    offer = await opts.listen!.sessions(target);
  } catch (err) {
    say(context, slot, failedNote(message(err)));
    rest(context, slot);
    return;
  }
  rest(context, slot);
  const plan = listenPlan(offer.sessions);
  if (plan.kind === 'none') {
    say(context, slot, noSessionNote(target, where.repo, where.checkout, offer.typing));
    slot.line = lineFor(offer, target);
    slot.queueable = !!opts.listen!.queue;
    shell.redraw();
  } else if (plan.kind === 'one') {
    await typeInto(context, slot, { session: plan.session, target, where });
  } else {
    slot.text = '';
    slot.line = null;
    slot.picking = plan.sessions;
    slot.folded = false;
    shell.redraw();
  }
}
