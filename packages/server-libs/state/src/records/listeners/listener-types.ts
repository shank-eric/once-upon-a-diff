/** What a listener's heartbeat holds, and the listener the readers make of it. */
/** A listener's last heartbeat, <home>/listeners/<consumer>.json. */
export interface Beat {
  consumer: string;
  pid: number;
  state: 'waiting' | 'handling';
  at: string;
  question?: string | null;
  /** every question a handover carried, when it carried more than one */
  questions?: string[];
  repo?: string | null;
  story?: string | null;
  /** the Claude Code session that runs the wait, and whether it was told not to relay (binding.ts) */
  session?: string | null;
  norelay?: boolean;
  builds?: boolean;
  fixes?: boolean;
  /** a story wait that stopped itself (and the catch-up waits after it): not to be started again, so not a listener */
  stopped?: boolean;
}

/** A listener as listeners() reads it: its last beat, and whether it's live. */
export interface Listener {
  consumer: string;
  /** the `once-upon wait` process, whose parent chain leads to the Claude Code session that runs it */
  pid: number;
  state: Beat['state'];
  at: string;
  age_s: number;
  live: boolean;
  question: string | null;
  questions: string[];
  repo: string | null;
  story: string | null;
  session: string | null;
  no_relay: boolean;
  builds: boolean;
  fixes: boolean;
}
