import type { BacklogEvent, BacklogItem } from '../types.ts';

export interface BacklogMarks {
  reopened?: string;
  someday?: string;
}

/** What the fold keeps while it reads the events. */
export interface BacklogFold {
  items: Map<string, BacklogItem>;
  /** what each item was added with, which a reopen goes back to (a start overwrote the branch and the repo) */
  added: Map<string, { branch: string | null; repo: string | null }>;
  /** when each item was last reopened and set aside, which `reset_at` reads */
  marks: Map<string, BacklogMarks>;
  /** what each drop changed on its card, latest last, which an undrop puts back */
  drops: Map<string, DropSnapshot[]>;
  order: string[];
}

/** The fields a drop rewrites, as they stood (a key the card did not have is absent): an undrop sets them back. */
export type DropSnapshot = Pick<
  BacklogItem,
  'state' | 'dropped_at' | 'someday' | 'hold' | 'hold_reason' | 'hold_at'
>;
export const DROP_KEYS = [
  'state',
  'dropped_at',
  'someday',
  'hold',
  'hold_reason',
  'hold_at',
] as const;

/** One event applied to the card it names (`item`, undefined for an id no add made yet); each op takes the events that apply to its card and ignores the rest. */
export interface BacklogStep<Op extends BacklogEvent['op'] = BacklogEvent['op']> {
  fold: BacklogFold;
  event: Extract<BacklogEvent, { op: Op }>;
  item: BacklogItem | undefined;
  when: string;
  who: string;
}
