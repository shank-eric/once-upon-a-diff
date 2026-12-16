import { useRef, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import { sameLaneKey } from '/assets/terms/lane-key.ts';
import type { BoardCard, BoardData } from '/assets/types.ts';
import type { Api } from '/assets/board/shared.ts';

/** The ids of the Backlog cards in a card's lane, in the order the board shows them. */
function backlogLane(card: BoardCard, board: BoardData | null): string[] {
  const lane = board?.lanes.find((one) => sameLaneKey(one.key, card.lane));
  return (lane?.cards ?? [])
    .filter((one) => one.column === 'backlog' && one.backlog && !one.backlog.someday)
    .map((one) => (one.backlog as { id: string }).id);
}

/** Where `dragged` goes in its lane's ids if put before (or after) `target`: before the item now there, or the bottom. */
function placeAmong(
  ids: string[],
  dragged: string,
  target: string,
  after: boolean,
): { before: string } | { edge: 'top' | 'bottom' } | null {
  const rest = ids.filter((one) => one !== dragged);
  const slot = rest.indexOf(target) + (after ? 1 : 0);
  if (rest.indexOf(target) < 0 || slot === ids.indexOf(dragged)) {
    return null;
  }
  return slot >= rest.length ? { edge: 'bottom' } : { before: rest[slot] };
}

type Where = { before: string } | { edge: 'top' | 'bottom' };
const findItem = (board: BoardData, id: string) =>
  board.lanes.flatMap((lane) => lane.cards).find((one) => one.backlog?.id === id);

/** What a Backlog card needs for drag and drop (from useBacklogDnd): its marks and its handlers. */
export type CardDnd = {
  dragging: boolean;
  mark: 'before' | 'after' | null;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

function dropTarget(event: DragEvent, draggedId: string, board: BoardData) {
  const first = draggedId ? findItem(board, draggedId) : null;
  const list = event.currentTarget as Element;
  if (!first) {
    return null;
  }
  const cards = [...list.children].filter(
    (card) =>
      card.hasAttribute('data-backlog-card') &&
      sameLaneKey(card.getAttribute('data-lane') ?? '', first.lane),
  ) as HTMLElement[];
  if (!cards.length) {
    return null;
  }
  const below = cards.find((card) => {
    const box = card.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2;
  });
  const card = below || cards[cards.length - 1];
  const after = !below;
  const id = card.dataset.backlogCard || '';
  const where = placeAmong(backlogLane(first, board), draggedId, id, after);
  return where ? { id, after, where } : null;
}

/** Whether a key moves a card: Alt+Up or Alt+Down, not on a someday card (not in the lane's order: moving it would lose its old place), not while typing in the card's edit form. */
function isReorderKey(event: KeyboardEvent, card: BoardCard): boolean {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false;
  }
  if (card.backlog?.someday) {
    return false;
  }
  return !(event.target as HTMLElement | null)?.closest?.('form, input, textarea');
}

/** Moves a card. `keepFocus` (the keyboard's move) puts the keyboard back on the card once the move's own redraw has placed it. */
async function moveCard(api: Api, id: string, where: Where, keepFocus: boolean) {
  try {
    await api.bridge.ask(ROUTES.boardBacklogMove, { body: { id, ...where } });
  } catch (err) {
    alert(`Couldn't move it: ${(err as Error).message}`);
  }
  await api.refresh();
  // the redraw is done (a poll before it left the card where it was, and no redraw after this one has moved it yet)
  if (keepFocus) {
    document.querySelector<HTMLElement>(`[data-backlog-card="${id}"]`)?.focus();
  }
}

/**
 * Reordering a Backlog lane: drag a card, or Alt+Up and Alt+Down on a focused one. `cardDnd` is what each card is given and
 * `listProps` goes on the lane's list (the drop target: the gaps between cards count too). The slot is before the first
 * card whose middle is below the pointer, else after the last, and none for a slot that leaves the order as it is.
 */
export function useBacklogDnd(api: Api) {
  const dragged = useRef('');
  const [dragId, setDragId] = useState('');
  /** The card the drop line is on, and which side: "<id>|before" or "<id>|after" ('' for none). */
  const [mark, setMark] = useState('');

  const move = (id: string, where: Where, keepFocus = false) => moveCard(api, id, where, keepFocus);

  const endDrag = () => {
    dragged.current = '';
    setDragId('');
    setMark('');
  };

  return {
    cardDnd(card: BoardCard): CardDnd {
      const id = card.backlog?.id ?? '';
      const [markId, side] = mark.split('|');
      return {
        dragging: dragId === id,
        mark: markId === id && id ? (side as 'before' | 'after') : null,
        onDragStart(event) {
          dragged.current = id;
          setDragId(id);
          event.dataTransfer?.setData('text/plain', id);
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
          }
        },
        onDragEnd: endDrag,
        // Alt+Up or Alt+Down on a focused Backlog card moves it within its lane (the keyboard's way to reorder)
        onKeyDown(event) {
          if (!isReorderKey(event, card)) {
            return;
          }
          event.preventDefault();
          const ids = backlogLane(card, api.board);
          const goingUp = event.key === 'ArrowUp';
          const neighbour = ids[ids.indexOf(id) + (goingUp ? -1 : 1)];
          const where = neighbour ? placeAmong(ids, id, neighbour, !goingUp) : null;
          if (where) {
            void move(id, where, true);
          }
        },
      };
    },
    listProps: {
      onDragOver(event: DragEvent) {
        const over = dropTarget(event, dragged.current, api.board);
        if (over) {
          event.preventDefault();
        }
        // a pointer still over the same slot keeps its line
        setMark(over ? `${over.id}|${over.after ? 'after' : 'before'}` : '');
      },
      // the pointer left the list (onto a heading, the gap between lanes, another column): no drop line there
      onDragLeave(event: DragEvent) {
        const list = event.currentTarget as Element;
        const entered = event.relatedTarget as Node | null;
        if (!entered || !list.contains(entered)) {
          setMark('');
        }
      },
      onDrop(event: DragEvent) {
        const over = dropTarget(event, dragged.current, api.board);
        const id = dragged.current;
        setMark('');
        if (!over || !id) {
          return;
        }
        event.preventDefault();
        dragged.current = '';
        setDragId('');
        void move(id, over.where);
      },
    },
  };
}
