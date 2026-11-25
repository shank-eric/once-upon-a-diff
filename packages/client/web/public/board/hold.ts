/*
 * The Hold / Release button of a card (shared by the Backlog card and the work card, which each import it from here, since a
 * region imports no other region). Hold opens a small form for an optional reason; Release is one click. `hold` is the card's
 * item mark: 'off' while `backlog hold` takes it, 'on' while it is held (a live run included), absent for a closed card.
 */
import { html, useEffect, useRef, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import { ActionButton, useBusy } from '/assets/ui-kit/components/action-button.ts';
import { BACKLOG_NOTE_MAX } from '/assets/terms/text.ts';
import type { Api } from '/assets/board/shared.ts';

export function HoldControl(props: { id: string; hold?: 'on' | 'off'; api: Api }) {
  const { id, hold, api } = props;
  const [asking, setAsking] = useState(false);
  const { busy, run } = useBusy();
  const reasonRef = useRef<HTMLInputElement | null>(null);
  // focused once, as the form opens: a ref callback made fresh each draw would pull the focus back on every poll's redraw
  useEffect(() => {
    if (asking) {
      reasonRef.current?.focus();
    }
  }, [asking]);
  const send = async (held: boolean, reason?: string) => {
    try {
      await api.bridge.ask(ROUTES.boardBacklogHold, {
        body: { id, on: held, ...(reason ? { reason } : {}) },
      });
      setAsking(false);
    } catch (err) {
      alert(`Couldn't ${held ? 'hold' : 'release'} it: ${(err as Error).message}`);
    }
    await api.refresh();
  };
  if (hold === 'on') {
    return html`<${ActionButton} attrs=${{ 'data-backlog-release': id }} onClick=${() => send(false)} title="Take it off hold: back where its runs put it">Release</${ActionButton}>`;
  }
  if (hold !== 'off') {
    return null;
  }
  if (!asking) {
    return html`<button type="button" data-backlog-hold=${id} onClick=${() => setAsking(true)} title="Pause it: out of the columns, in the On hold section, its work still counts">Hold</button>`;
  }
  const submit = (event: Event) => {
    event.preventDefault();
    const input = (event.currentTarget as HTMLElement).querySelector('input') as HTMLInputElement;
    return run('hold', () => send(true, input.value.trim()));
  };
  return html`<form class="ou-board-add" data-backlog-hold-form onSubmit=${submit}>
    <input type="text" name="reason" placeholder="Why (optional)" maxlength=${BACKLOG_NOTE_MAX} aria-label="Reason for the hold" ref=${reasonRef} />
    <div class="ou-board-add-actions"><button type="submit" disabled=${busy !== null}>Hold</button> <button type="button" data-backlog-hold-cancel onClick=${() => setAsking(false)}>Cancel</button></div>
  </form>`;
}
