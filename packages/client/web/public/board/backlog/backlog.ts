/*
 * The Backlog column's parts, drawn by Preact (ADR-14): a Backlog card (Assign, Edit, Drop), the + Add button and
 * Add panel, and drag and drop (and Alt+Up/Down) to reorder a lane. The page root calls the two hooks, so the Backlog
 * column (the columns region) gets its button, its panel and its drag handlers handed in and imports none of this.
 */
import { html, useLayoutEffect, useRef, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import type { BoardCard } from '/assets/types.ts';
import {
  CardTrees,
  FINDINGS_CHIPS,
  OUTSIDE_CHIP,
  RecordFix,
  type Api,
} from '/assets/board/shared.ts';
import { Chips } from '/assets/ui-kit/components/chip.ts';
import { Banner } from '/assets/ui-kit/components/banner.ts';
import { ActionButton, useBusy } from '/assets/ui-kit/components/action-button.ts';
import { ago } from '/assets/terms/time.ts';
import { HoldControl } from '/assets/board/hold.ts';
import { agentOnlyChips, startedChips, waitsChip } from '/assets/board/backlog/started-chips.ts';
import { BACKLOG_NOTE_MAX, repoName } from '/assets/terms/text.ts';
import type { CardDnd } from '/assets/board/backlog/backlog-dnd.ts';

export { useAddPanel } from '/assets/board/backlog/add-panel.ts';
export { useBacklogDnd, type CardDnd } from '/assets/board/backlog/backlog-dnd.ts';

/**
 * Edit: a form on the card with its title, note and repo (empty for none). Save sends only the fields that changed, and
 * closes the form (nothing changed: nothing sent). The inputs keep what is typed through every redraw, like the Add panel's.
 */
function EditForm(props: { card: BoardCard; id: string; api: Api; close: () => void }) {
  const { card, id, api, close } = props;
  const { busy, run } = useBusy();
  const formRef = useRef<HTMLFormElement | null>(null);
  // what the bridge said about the repo typed here, when the edit was saved anyway (it only warns)
  const [warning, setWarning] = useState<string | null>(null);
  // filled once, as it opens: setting the value on each draw would put back what a poll's redraw found, over what is typed
  useLayoutEffect(() => {
    const fields = { title: card.title, note: card.detail ?? '', repo: card.repo ?? '' };
    for (const [name, text] of Object.entries(fields)) {
      (
        formRef.current?.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLTextAreaElement
      ).value = text;
    }
    (formRef.current?.querySelector('[name="title"]') as HTMLInputElement).focus();
  }, []);
  const submit = (event: Event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLElement;
    const value = (name: string) =>
      (
        form.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLTextAreaElement
      ).value.trim();
    const was = { title: card.title, note: card.detail ?? '', repo: card.repo ?? '' };
    const changes: Record<string, string> = {};
    for (const field of ['title', 'note', 'repo'] as const) {
      if (value(field) !== was[field]) {
        changes[field] = value(field);
      }
    }
    if (!Object.keys(changes).length) {
      return close();
    }
    return run('save', async () => {
      try {
        setWarning(null);
        const saved = await api.bridge.ask(ROUTES.boardBacklogEdit, { body: { id, ...changes } });
        if (saved.warnings?.length) {
          setWarning(saved.warnings.join(' '));
        } else {
          close();
        }
      } catch (err) {
        alert(`Couldn't save it: ${(err as Error).message}`);
      }
      await api.refresh();
    });
  };
  return html`<form class="ou-board-add" data-backlog-edit-form ref=${formRef} onSubmit=${submit}>
    <input type="text" name="title" placeholder="Title" maxlength="200" required aria-label="Backlog item title" />
    <textarea name="note" rows="3" placeholder="Note (optional)" maxlength=${BACKLOG_NOTE_MAX} aria-label="Note"></textarea>
    <input type="text" name="repo" placeholder="owner/name (empty for no repo)" aria-label="Repo" />
    ${warning && html`<${Banner} tone="warn" role="status" data-backlog-edit-warning>Saved. ${warning}</${Banner}>`}
    <div class="ou-board-add-actions"><button type="submit" disabled=${busy !== null}>Save</button> <button type="button" data-backlog-edit-cancel onClick=${close}>${warning ? 'Done' : 'Cancel'}</button></div>
  </form>`;
}

type Item = NonNullable<BoardCard['backlog']>;

function cardMeta(card: BoardCard, item: BoardCard['backlog'], now: number): string {
  return [
    repoName(card.repo),
    // a started card's branch is in its "started on" chip
    !item?.started && card.branch,
    ago(card.since, now) && `added ${ago(card.since, now)}`,
    item && item.added_by !== 'board' && item.added_by !== 'you' && `by ${item.added_by}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

const dropItem = async (api: Api, id: string) => {
  try {
    await api.bridge.ask(ROUTES.boardBacklogDrop, { body: { id } });
  } catch (err) {
    alert(`Couldn't drop it: ${(err as Error).message}`);
  }
  await api.refresh();
};

const setAside = async (api: Api, id: string, aside: boolean) => {
  try {
    await api.bridge.ask(ROUTES.boardBacklogSomeday, { body: { id, on: aside } });
  } catch (err) {
    alert(`Couldn't ${aside ? 'set it aside' : 'bring it back'}: ${(err as Error).message}`);
  }
  await api.refresh();
};

function noteRows(card: BoardCard) {
  return html`${card.on_hold?.reason && html`<div class="ou-board-detail ou-board-note" data-on-hold-note>${card.on_hold.reason}</div>`}
    ${card.detail && html`<div class="ou-board-detail ou-board-note" title=${card.detail}>${card.detail}</div>`}
    ${card.story_ready && html`<div class="ou-board-detail ou-board-note" data-story-ready>story ready to read</div>`}`;
}

function startedRows(item: BoardCard['backlog']) {
  return html`${item?.started && html`<${Chips} items=${startedChips(item.started)} />`}
    ${item?.agent && !item.started && html`<${Chips} items=${agentOnlyChips(item.agent)} />`}
    ${item?.waits_for && html`<div class="ou-board-detail ou-board-note" data-waits-for>${waitsChip(item.waits_for)}</div>`}`;
}

function chipRows(card: BoardCard, item: BoardCard['backlog']) {
  return html`${card.outside && html`<${Chips} items=${[OUTSIDE_CHIP]} />`}
    ${card.findings && html`<${Chips} items=${[FINDINGS_CHIPS[card.findings]]} />`}
    ${item && !item.started && !(item.agent && !item.agent.tried) && html`<div class="ou-board-startline"><code>${item.start_line}</code></div>`}`;
}

function somedayButton(item: Item, api: Api) {
  return html`<${ActionButton} attrs=${{ 'data-backlog-someday': item.id }} onClick=${() => setAside(api, item.id, !item.someday)} title=${item.someday ? 'Back in the main Backlog, in its old place' : 'Maybe someday: out of the main Backlog, into the Someday section'}>${item.someday ? 'Back to backlog' : 'Someday'}</${ActionButton}>`;
}

function itemButtons(parts: {
  card: BoardCard;
  item: Item;
  editing: boolean;
  edit: () => void;
  api: Api;
}) {
  const { card, item, editing, edit, api } = parts;
  return html`${!item.started && !editing && html`<button type="button" data-backlog-edit=${item.id} onClick=${edit} title="Change its title, note or repo">Edit</button>`}
      ${card.column === 'backlog' && !item.started && somedayButton(item, api)}
      <${HoldControl} id=${item.id} hold=${item.hold} api=${api} />
      <${ActionButton} attrs=${{ 'data-backlog-drop': item.id }} onClick=${() => dropItem(api, item.id)} title="Drop it from the backlog (the line stays in the file)">Drop</${ActionButton}>`;
}

const cardClasses = (card: BoardCard, dnd: CardDnd) =>
  [
    `ou-board-card ou-board-c-${card.column}`,
    dnd.dragging && 'ou-board-dragging',
    dnd.mark && `ou-board-drop-${dnd.mark}`,
  ]
    .filter(Boolean)
    .join(' ');

const isDraggable = (item: BoardCard['backlog'], editing: boolean) =>
  !item?.started && !item?.someday && !editing;

/** A Backlog card: what was kept, who kept it and when, and the line that starts it (to paste into a session). */
export function BacklogCard(props: { card: BoardCard; now: number; api: Api; dnd: CardDnd }) {
  const { card, now, api, dnd } = props;
  const item = card.backlog;
  const [editing, setEditing] = useState(false);
  return html`<li class=${cardClasses(card, dnd)} data-card=${card.id} data-backlog-card=${item?.id ?? ''} data-lane=${card.lane} draggable=${isDraggable(item, editing)} tabindex="0" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onDragStart=${dnd.onDragStart} onDragEnd=${dnd.onDragEnd} onKeyDown=${dnd.onKeyDown}>
    <div class="ou-board-title" title=${card.title}>${card.title}</div>
    <div class="ou-local-muted ou-board-meta">${cardMeta(card, item, now)}</div>
    ${editing && item && html`<${EditForm} card=${card} id=${item.id} api=${api} close=${() => setEditing(false)} />`}
    ${noteRows(card)}
    ${startedRows(item)}
    ${chipRows(card, item)}
    <${CardTrees} card=${card} now=${now} api=${api} />
    <div class="ou-board-actions">
      ${card.outside && html`<${RecordFix} card=${card} api=${api} />`}
      ${item && itemButtons({ card, item, editing, edit: () => setEditing(true), api })}
    </div>
  </li>`;
}
