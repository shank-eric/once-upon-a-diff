import type { Printable, StopScope } from '../hand-over.ts';

/** A flag as the command line parsed it: its text, true for a bare flag, or missing. */
export type Flag = string | true | undefined;

/** What `wait` was asked for: the flags of `once-upon wait`, and the folder it runs in (the checkout it tells the bridge of). */
export interface WaitOptions {
  repo?: Flag;
  story?: Flag;
  type?: Flag;
  consumer?: Flag;
  /** seconds; none means wait for ever */
  timeout?: Flag;
  noAutoStop?: boolean;
  /** a listener the user started by hand: no idle stop, but the board's Stop listening still ends a repo wait */
  keep?: boolean;
  noRelay?: boolean;
  /** seconds between looks at the inbox when nothing has changed (default 2); tests shorten it so a short --timeout ends at once */
  pollSeconds?: number;
  /** ms a session may sit idle before the wait stops (default an hour); tests only */
  sessionIdleMs?: number;
  /** the pid the search for the wait's Claude process starts from (default its parent); tests only */
  sessionFromPid?: number;
  cwd: string;
}

/** What a wait covers: the beat says so, for the status light and the routing. */
export type WaitScope = {
  repo?: string;
  story?: string;
  builds?: boolean;
  fixes?: boolean;
  /** the Claude Code session this wait runs in, and --no-relay: the beat says so, for the panel's "who answers" (binding.ts) */
  session?: string;
  norelay?: boolean;
};

/** An entry the wait hands over, with the lines that tell the session what to do with it. */
export interface HandedItem {
  entry: Printable;
  /** set when the entry goes on to the agent that built its story: the message to send and what to do if it can't be reached */
  relay?: { agent: string; message: string; fallback: string };
  /** after `describe(entry)`: the relay block, or the usual lines for the entry's kind (one print each) */
  lines: string[];
}

export type WaitOutcome =
  | { kind: 'handed'; items: HandedItem[] }
  | { kind: 'timeout' }
  | { kind: 'stopped'; scope: StopScope; reason: string };
