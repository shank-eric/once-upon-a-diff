/** A cursor under <home>/cursors/<consumer>.json is a byte offset; a line that is not a known type is skipped. */
import { tailLog } from '@once-upon-a-diff/adapters/stores/fs/tail-log';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { existsSync, readdirSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import path from 'node:path';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import {
  readJson,
  writeFileAtomic,
  writeJsonAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import {
  ownerOnly,
  ensureDir,
  appendText,
  writeText,
} from '@once-upon-a-diff/adapters/stores/fs/files';
import { readInboxEntry, type InboxEntry } from '@once-upon-a-diff/contracts/files/schemas';
import { strictInboxEntry } from '@once-upon-a-diff/contracts/files/strict';
import { foldQuestions } from './inbox-questions.ts';
import type { QuestionWithAnswers } from './inbox-questions.ts';
import { checkWrite } from '@once-upon-a-diff/foundation/shared-files';

export type { InboxEntry };
type Entry<T extends InboxEntry['type']> = Extract<InboxEntry, { type: T }>;
export type QuestionEntry = Entry<'question'>;
export type NoteEntry = Entry<'note'>;
export type ReadEntry = Entry<'read'>;

export type { QuestionWithAnswers } from './inbox-questions.ts';

/** The entries in a file's text, in order. A line that isn't JSON, or isn't an entry, is skipped. */
function parseInboxEntries(text: string): InboxEntry[] {
  const entries: InboxEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue; // a bad line
    }
    const entry = readInboxEntry(value);
    if (entry) {
      entries.push(entry);
    }
  }
  return entries;
}

/** The entries in inbox.jsonl, tailed (`tailLog`). A caller never changes one. */
export const inboxEntriesIn = tailLog(parseInboxEntries);

export class Inbox {
  declare home: string;
  declare file: string;
  private homeMade = false;
  constructor(home: string) {
    this.home = home;
    this.file = path.join(home, 'inbox.jsonl');
  }

  /** Before this inbox's first write: makes the home and makes it the user's alone. A reader never calls it. */
  private makeHome(): void {
    if (!this.homeMade) {
      ownerOnly(this.home);
      this.homeMade = true;
    }
  }

  /** Makes the inbox file when it is not there yet (a reader needs one to take a cursor from). */
  ensureFile(): void {
    if (!existsSync(this.file)) {
      this.makeHome();
      writeText(this.file, '', 0o600);
    }
  }

  /** The entry as it will be written, with an id (unless it has one) and the time. Throws when it may not be written. */
  prepare<E extends { type: string; id?: string }>(entry: E): E & { id: string; at: string } {
    const full = {
      id: entry.id || newId(entry.type ? entry.type[0] : 'e'),
      at: new Date().toISOString(),
      ...entry,
    };
    checkWrite(this.file, full, readInboxEntry, strictInboxEntry);
    return full;
  }

  check(entry: { type: string; id?: string; [field: string]: unknown }): void {
    this.prepare(entry);
  }

  /** Appends the entry with an id (unless it has one) and the time. Throws, writing nothing, when it may not be written. */
  append<E extends { type: string; id?: string }>(entry: E): E & { id: string; at: string } {
    const full = this.prepare(entry);
    this.makeHome();
    appendText(this.file, JSON.stringify(full) + '\n', 0o600);
    return full;
  }

  /** Entries from byte `offset` on: {entries, offset} where offset is where the next read starts. */
  readFrom(offset = 0): { entries: InboxEntry[]; offset: number } {
    if (!existsSync(this.file)) {
      return { entries: [], offset: 0 };
    }
    const size = statSync(this.file).size;
    if (offset > size) {
      offset = 0;
    } // the file was truncated or replaced
    if (offset === size) {
      return { entries: [], offset };
    }
    const buf = Buffer.alloc(size - offset);
    const descriptor = openSync(this.file, 'r');
    try {
      readSync(descriptor, buf, 0, buf.length, offset);
    } finally {
      closeSync(descriptor);
    }
    const text = buf.toString('utf8');
    const end = text.lastIndexOf('\n') + 1; // leave a half-written last line for next time
    return {
      entries: parseInboxEntries(text.slice(0, end)),
      offset: offset + Buffer.byteLength(text.slice(0, end)),
    };
  }

  /** Every entry, oldest first: read once and then only as far as the file has grown, so a pulse parses what was appended. */
  all(): InboxEntry[] {
    return inboxEntriesIn(this.file);
  }

  /** Questions for a story, oldest first, each with its answers. */
  questions(story?: string | null): QuestionWithAnswers[] {
    return foldQuestions(this.all(), story);
  }

  cursorFile(consumer: string | null | undefined): string {
    const safe = String(consumer || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(this.home, 'cursors', `${safe}.json`);
  }
  getCursor(consumer: string | null | undefined): number {
    return readJson<{ offset?: number }>(this.cursorFile(consumer), {})?.offset || 0;
  }
  setCursor(consumer: string | null | undefined, offset: number): void {
    this.makeHome();
    ensureDir(path.join(this.home, 'cursors'));
    writeFileAtomic(
      this.cursorFile(consumer),
      JSON.stringify({ offset, at: new Date().toISOString() }),
    );
  }
  /** Moves every consumer's cursor to where `remap` puts its offset: after the file was rewritten (doctor --fix). */
  moveCursors(remap: (offset: number) => number): void {
    const dir = path.join(this.home, 'cursors');
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith('.json'));
    } catch {
      return; // no cursors yet
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const cursor = readJson<{ offset?: number; at?: string }>(file, {});
      if (typeof cursor?.offset === 'number' && cursor.offset > 0) {
        writeFileAtomic(file, JSON.stringify({ ...cursor, offset: remap(cursor.offset) }));
      }
    }
  }

  /** `advance` runs under the inbox's lock: `doctor --fix` swaps the file under it, and an offset into the old file would read as a truncation. */
  unread(consumer: string | null | undefined, { advance = false } = {}): InboxEntry[] {
    const read = () => {
      const { entries, offset } = this.readFrom(this.getCursor(consumer));
      if (advance) {
        this.setCursor(consumer, offset);
      }
      return entries;
    };
    return advance ? withLock(this.file, read) : read();
  }
}

/** A list of ids kept in a small JSON file, empty when there is none (the questions a wait left to a story listener). */
export const readIdList = (file: string): string[] => readJson<string[]>(file, []) || [];

export const writeIdList = (file: string, ids: string[]): void => writeJsonAtomic(file, ids);

/** The entries a --type, --story or --repo flag asks for (`inbox` and `wait` both filter this way). */
export function filterEntries<
  E extends { type: string; story?: string | null; repo?: string | null },
>(entries: E[], opts: Record<string, unknown>): E[] {
  const types = opts.type ? String(opts.type).split(',') : null;
  return entries.filter(
    (entry) =>
      (!types || types.includes(entry.type)) &&
      (!opts.story || entry.story === opts.story) &&
      (!opts.repo || sameRepo(entry.repo, opts.repo)),
  );
}
