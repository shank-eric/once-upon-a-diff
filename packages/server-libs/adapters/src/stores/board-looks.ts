/*
 * The board's background git looks, kept in a file in the bridge's home so a restart starts from what the last run saw
 * (board.ts): which tips moved past which commits (a pair of shas, never stale), where story refs were, and how far
 * branches are ahead of origin.
 */
import path from 'node:path';
import { readJson, writeFileAtomicAsync } from './fs/json-file.ts';

export interface BoardLooks {
  /** `told\0tip` -> the answer and when the pair was last asked about (for pruning) */
  moves: Record<string, { moved: boolean; seen: number }>;
  tips: Record<string, { at: number; tip: string | null }>;
  aheads: Record<string, { at: number; count: number | null; diverged?: true }>;
}

const file = (home: string) => path.join(home, 'board-looks.json');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isNumber = (value: unknown): value is number => typeof value === 'number';

/** The entries of one section that pass `valid`; anything else is dropped. */
function entries<T>(
  raw: unknown,
  valid: (one: Record<string, unknown>) => boolean,
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isRecord(raw)) {
    return out;
  }
  for (const [key, one] of Object.entries(raw)) {
    if (isRecord(one) && valid(one)) {
      out[key] = one as T;
    }
  }
  return out;
}

/** The kept looks; a missing or unreadable file, or a wrong-shaped entry, is nothing kept. */
export function readBoardLooks(home: string): BoardLooks {
  const raw = readJson<unknown>(file(home), null);
  const top = isRecord(raw) ? raw : {};
  return {
    moves: entries(top.moves, (one) => typeof one.moved === 'boolean' && isNumber(one.seen)),
    tips: entries(
      top.tips,
      (one) => isNumber(one.at) && (typeof one.tip === 'string' || one.tip === null),
    ),
    aheads: entries(
      top.aheads,
      (one) => isNumber(one.at) && (isNumber(one.count) || one.count === null),
    ),
  };
}

/**
 * Writes the looks file without holding the caller's event loop (the flush is async) and in the order asked: each write
 * starts only after the one before it has landed, so a later write never loses a rename race to an earlier one. A failed
 * write is dropped (the next one writes again). `close()` resolves once every write asked for so far has landed.
 */
export class BoardLooksWriter {
  private last: Promise<void> = Promise.resolve();

  private readonly home: string;

  constructor(home: string) {
    this.home = home;
  }

  write(looks: BoardLooks): void {
    const text = JSON.stringify(looks); // the looks as they are now, not as they are when the write gets its turn
    this.last = this.last
      .then(() => writeFileAtomicAsync(file(this.home), text))
      .catch(() => undefined);
  }

  close(): Promise<void> {
    return this.last;
  }
}
