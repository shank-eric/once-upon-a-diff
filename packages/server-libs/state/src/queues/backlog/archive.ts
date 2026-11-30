/*
 * The cards `once-upon compact` moved out of backlog.jsonl (`<home>/archive/backlog-YYYY-MM.jsonl`), folded like the log. The board never
 * reads them; `card status` does, for a card that has gone from the log.
 */
import { readArchive } from '@once-upon-a-diff/adapters/stores/fs/archive';
import { appendLogLine, jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { BacklogStore, foldBacklogEvents } from './backlog/index.ts';
import { isListed } from './card-state.ts';
import type { BacklogItem } from './types.ts';

/** The archived cards (none when nothing was archived). */
export function archivedCards(home: string): BacklogItem[] {
  return foldBacklogEvents(
    jsonLines(readArchive(home, 'backlog')).flatMap((value) => readBacklogEvent(value) ?? []),
  );
}

/**
 * Puts an archived card's rows back at the end of backlog.jsonl (their own `at` kept), so it is stored again and can be reopened;
 * null when the card is not an archived card someone added or is already stored. Whatever its state (done or dropped): the usual `drop` and `reopen`
 * rules apply once it is back. The archive keeps its rows (it is only appended to; a reader takes each line once).
 */
export function restoreArchivedCard(home: string, id: string): BacklogItem | null {
  const store = new BacklogStore(home);
  if (store.items().some((one) => one.id === id)) {
    return null;
  }
  const rows = jsonLines(readArchive(home, 'backlog')).filter(
    (value) => (value as { id?: unknown } | null)?.id === id,
  );
  const events = rows.flatMap((value) => readBacklogEvent(value) ?? []);
  const item = foldBacklogEvents(events).find((one) => one.id === id);
  if (!item || !isListed(item)) {
    return null;
  }
  for (const row of rows) {
    appendLogLine(store.file, row);
  }
  return item;
}
