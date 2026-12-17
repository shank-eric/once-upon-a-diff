import type { MirrorMode } from '../registry.ts';
import type { RelatedRun } from '../related-runs.ts';
import type { RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';
import type { Liveness } from '../live-sids.ts';

/** What a start is asked for, as typed: strings that are empty count as absent. */
export interface RunStartInput {
  /** left out with `self`: the run is named `self-` and a fresh suffix */
  name: string;
  /** a parent session's own run (`agent start --self`): its sid and session are the caller's, its name is minted here */
  self?: boolean;
  sid?: string | null;
  /** the launching session's full id; the caller reads it (this never reads the environment) */
  session?: string | null;
  /** the Claude process the run starts under; absent, the nearest `claude` ancestor of this process (the tool that runs the CLI) */
  claudePid?: number | null;
  kind?: string | null;
  role?: string | null;
  /** absent carries over from the earlier run */
  standing?: boolean;
  /** a fixer run fixing a failed deploy: its start row records `deploy_fix` */
  deployFix?: boolean;
  conflictFix?: boolean;
  rebase?: boolean;
  task: string;
  model?: string | null;
  effort?: string | null;
  repo?: string | null;
  branch?: string | null;
  pr?: string | null;
  /** the checkout the run works in; names the repo unless `repo` says otherwise */
  cwd: string;
  card?: string | null;
  newCard?: boolean;
  /** another pass of this session's finished run of the name, on its card (never with `self`) */
  resume?: boolean;
  replaces?: string | null;
  lane?: string | null;
  notes?: string | null;
  by?: string | null;
  slots?: unknown;
  /** when the run began, for a run recorded after the fact (`recordFix`); absent: now */
  at?: Date;
}

export interface RunIo {
  warn?: (line: string) => void;
  mirror?: MirrorMode;
  /** the PR's head branch; defaults to asking gh. The seam core's tests use */
  prHead?: (repo: string, pr: number) => Promise<string | null>;
  /** who is alive (the live sessions' first 8 and the Claude processes) the sweep ends a gone session's runs by; defaults to the registry's and the process table's, and none closes nothing */
  liveness?: () => Promise<Liveness>;
}

export interface StartedRun {
  id: string;
  run: string;
  card: string | null;
  /** the branch (and repo) the card was stamped with, when it had none */
  stamped: { branch: string; repo: string | null } | null;
  /** the open card on the run's branch that this start joined, instead of making its own; null when it made one or named one */
  joined: { card: string; title: string; branch: string } | null;
  /** the session's earlier recent no-card runs, when this start made a card of its own beside them; empty otherwise (see related-runs.ts) */
  related: RelatedRun[];
  /** whether --new-card would be taken on this start: a critic or fixer (by role or kind) works on a card, so it never is */
  newCardAllowed: boolean;
  /** the card's later review round (new commits on top of a push) this run is in, with the pushed tip it starts from; null in a first round */
  round: RoundBase | null;
}
