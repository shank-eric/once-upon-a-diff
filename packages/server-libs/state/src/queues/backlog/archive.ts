/* The cards `once-upon compact` moved out of backlog.jsonl, folded like the log; the board never reads them, `card status` does. */
import { readArchive } from '@once-upon-a-diff/adapters/stores/fs/archive';
import { appendLogLine, jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { BacklogStore, foldBacklogEvents } from './index.ts';
import { isListed } from './cards/state.ts';
import type { BacklogItem } from './types.ts';

/** The archived cards (none when nothing was archived). */
export function archivedCards(home: string): BacklogItem[] {
  return foldBacklogEvents(
    jsonLines(readArchive(home, 'backlog')).flatMap((value) => readBacklogEvent(value) ?? []),
  );
}

/** The archive is only appended to, so this appends the card's rows back (their own `at` kept); null when it is not an archived card someone added. */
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
