/** What the backlog's store takes. */
import type { CardSource } from './types.ts';

/** Where a move puts an item: before another one, or at the top or the bottom. */
export type MoveTo = { before: string } | { edge: 'top' | 'bottom' };

/** What an edit changes: a field left out (undefined) stays; an empty note or repo clears it. */
export interface EditInput {
  title?: string;
  note?: string | null;
  repo?: string | null;
  story?: string | null;
}

export interface AddInput {
  /** an implicit card's id, kept when it is adopted (`backlog adopt`); a fresh `bl_` id when left out */
  id?: string;
  title: string;
  note?: string | null;
  repo?: string | null;
  branch?: string | null;
  by?: string | null;
  /** what made the card (ADR-29); `backlog` when left out */
  source?: CardSource;
  worktree?: string | null;
  pr?: number | null;
  story?: string | null;
  session?: string | null;
  /** when the card was first made, as an ISO time in the past (a backfilled card's: its first run's start); now when left out */
  at?: string | null;
}

/** The facts a `link` writes onto a card (ADR-29): the ones it carries are set, the rest stay. */
export interface LinkInput {
  repo?: string | null;
  branch?: string | null;
  worktree?: string | null;
  pr?: number | null;
  story?: string | null;
  session?: string | null;
  /** only `backlog`: lists a card an agent made (`backlog adopt`) */
  source?: 'backlog';
  /** when the bridge first saw the card's work merged with no merge time (an ISO time; kept once, the first one stays) */
  mergeNoticedAt?: string | null;
  by?: string | null;
}

/** What a landing carries: the sha it landed as, who recorded it, and when GitHub merged it (a merge-landed card's own time). */
export interface DoneInput {
  sha?: string | null;
  by?: string | null;
  mergedAt?: string | null;
  /** what the work came to (a research card's findings), kept on the card */
  outcome?: string | null;
}
