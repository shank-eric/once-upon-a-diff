/* Starts over when the file shrinks or is replaced; a hand edit that keeps size, inode and first bytes goes unnoticed. */
import { logState, readLogFrom, readLogHead } from './jsonl.ts';

/** How much of the start of the file says it is still the file that was read. */
const FINGERPRINT_BYTES = 256;

interface Read<T> {
  ino: number;
  /** the bytes parsed: the end of the last line that has its newline */
  consumed: number;
  /** the first bytes of the file (at most FINGERPRINT_BYTES, and no more than were parsed) when it was read */
  head: Buffer;
  items: T[];
}

export function tailLog<T>(parse: (text: string) => T[]): (file: string) => T[] {
  const reads = new Map<string, Read<T>>();
  const sameStart = (file: string, known: Read<T>): boolean =>
    readLogHead(file, known.head.length).equals(known.head);

  return (file) => {
    const state = logState(file);
    if (!state) {
      reads.delete(file);
      return [];
    }
    let known = reads.get(file);
    if (
      !known ||
      known.ino !== state.ino ||
      state.size < known.consumed ||
      !sameStart(file, known)
    ) {
      known = { ino: state.ino, consumed: 0, head: Buffer.alloc(0), items: [] };
      reads.set(file, known);
    }
    if (state.size === known.consumed) {
      return known.items.slice();
    }
    const bytes = readLogFrom(file, known.consumed);
    const end = bytes.lastIndexOf(0x0a) + 1;
    for (const item of parse(bytes.subarray(0, end).toString('utf8'))) {
      known.items.push(item);
    }
    known.consumed += end;
    if (known.head.length < Math.min(FINGERPRINT_BYTES, known.consumed)) {
      known.head = readLogHead(file, Math.min(FINGERPRINT_BYTES, known.consumed));
    }
    const tail = bytes.subarray(end).toString('utf8');
    return tail ? [...known.items, ...parse(tail)] : known.items.slice();
  };
}
