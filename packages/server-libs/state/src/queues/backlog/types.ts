/* The backlog's item type. Types only, so backlog.ts and claims.ts both read it without importing each other. */

import type { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';

/** One line of backlog.jsonl, read. */
export type BacklogEvent = NonNullable<ReturnType<typeof readBacklogEvent>>;

/** What made a card (ADR-29): `backlog` is a card someone added; the others are cards the first fact about some work made. Only `backlog` cards are listed. */
export type CardSource = 'backlog' | 'agent' | 'session' | 'pr' | 'story';

/** One item as its events fold. */
export interface BacklogItem {
  id: string;
  title: string;
  note: string | null;
  repo: string | null;
  branch: string | null;
  added_by: string;
  added_at: string;
  state: 'open' | 'started' | 'dropped';
  /** what made the card; an old row with no `source` is `backlog` */
  source: CardSource;
  /** the checkout the work is in (a path), from a `link` (or an old claim row); null until one is learned */
  worktree: string | null;
  /** the PR's number, once GitHub answered for the card's branch (repo is the card's); null until then */
  pr: number | null;
  /** the id of the story built for the card's work; stories keep no card id */
  story: string | null;
  /** the full id of the Claude session that made a `session` or `agent` card */
  session: string | null;
  /**
   * the card's recorded link to its work (ADR-25): the repo and branch an `attach` event (dispatch, `agent start --card`, `backlog branch`)
   * or a `start` named. The one join the board reads; null until one is recorded, and after a reopen
   */
  attached?: { repo: string | null; branch: string; at: string } | null;
  started_at: string | null;
  started_by: string | null;
  dropped_at: string | null;
  /**
   * when the card's slate was last wiped: the latest someday on or reopen (a story told before it is not the card's work: the
   * board ignores it). Turning someday off clears it. An on hold card keeps its work, so a hold never sets it
   */
  reset_at?: string | null;
  /** when a `done` event recorded the work as landed (started items only), and the sha it landed as, when given */
  landed_at: string | null;
  landed_sha: string | null;
  /** what a `done` said it came to (a research card's findings file or summary), kept for the record; the first one wins */
  landed_outcome?: string | null;
  /** when the bridge first saw the card's work merged with no merge time known (written once by the card keeper); the Done window counts from it */
  merge_noticed_at?: string | null;
  /** on hold: paused by hand. Out of the board's columns (the On hold column), its work still counts, and no author starts on it. A done, a drop or a reopen clears it */
  hold: boolean;
  /** why the card is on hold, when the hold said (cleared with the hold) */
  hold_reason?: string | null;
  /** when the card was put on hold (cleared with the hold) */
  hold_at?: string | null;
  /** the card's critic is skipped by hand (Eric's call): a built card with no passing critic is Ready, not Agent checks */
  critic_skipped?: boolean;
  /** a research card (no code): its research run's done hand-back lands it, with no critic, story or deploy */
  research?: boolean;
  /** the id of a card this one waits for: it shows in Agent checks, or On hold once checked, until that card lands or is dropped (`waitsOn`) */
  waits_for?: string | null;
  /** maybe someday: out of the main list into the Someday section (an open card only; cleared when work starts on it) */
  someday: boolean;
  /** a display mark only (never in backlog.jsonl): `backlog list` sets it on a stored `source: agent` card no one has adopted (ADR-29) */
  implicit?: true;
}
