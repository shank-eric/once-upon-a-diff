import type { BoardAgent, BoardSession, PrInfo } from '@once-upon-a-diff/contracts/types';

export interface ColumnInput {
  sessions: (Pick<BoardSession, 'status' | 'thinking' | 'researched' | 'listed'> & {
    id?: string;
  })[];
  agents: (Pick<BoardAgent, 'status' | 'state'> & {
    sid?: string;
    kind?: BoardAgent['kind'];
    started_at?: BoardAgent['started_at'];
    stale?: boolean;
    gate?: BoardAgent['gate'];
    review?: boolean;
  })[];
  pr: PrInfo | null;
  /**
   * The built PR story: whether you have reviewed it, when you marked it by hand (ms; an auto-mark carries the time the
   * bridge noticed, so it doesn't count as your activity), and whether it was built after you last opened or reviewed
   * it (`unread`: false when you have never opened it, which is "ready for your review", not "back to you").
   */
  story: {
    reviewed: boolean;
    manualReviewedAt: number | null;
    unread: boolean;
    /** a local story (no PR): it waits in Ready for your review, never in Back to you, which is the GitHub side's */
    local?: boolean;
    /** a local story approved for its current head (Approve on its page): ready to ship, so Ready to ship while it has no PR */
    approved?: boolean;
    /** questions you asked in the story whose answers you haven't read: Claude handed something back, so Back to you on your own PR (Ready with no PR); on someone else's PR it is only a chip */
    answered?: number;
    /** its card landed (`backlog done`): a local story with no PR is Done, approved or not */
    landed?: boolean;
  } | null;
  /** a session is building, rebuilding or fixing for it */
  building?: boolean;
  /** a session's own card: how many agents it launched are running now (stages/dispatching.ts), which keep it Working below a question or a gate */
  launched?: { running: number };
  /** the branch has moved past the commit the story was told over (stages/moved.ts): a card that would be Ready is in Agent checks (retell owed) */
  moved?: boolean;
  /** an open PR whose branch has local commits origin lacks (yours, or someone else's with a local story): its work is on the Mac again (see `onLocalSide`) */
  ahead?: boolean;
}
