/** What the agent registry takes and what it needs from outside: the inputs of start, state, beat and finish, the log mirror and the card lookup. */
import { END_STATES, OPEN_STATES } from '@once-upon-a-diff/contracts/files/agent-states';
import { type AgentKind, type AgentResult, type AgentRole } from '../agent-types.ts';
import { KIND_ALIASES, type AgentEvent } from '../events.ts';
import type { LedgerAgent } from '../ledger.ts';

/** Which run an event is for: a name, and the launching session's first 8 characters when the caller knows them. */
export interface Target {
  sid?: string | null;
  /** the caller's own session (first 8), preferred when no sid is given and several sessions have an open run of the name */
  prefer?: string | null;
  /** the run the caller started (`agent start` prints it): an event for any other run is refused */
  run?: string | null;
  at?: Date;
  by?: string | null;
}

export interface StartInput extends Target {
  name: string;
  sid: string;
  /** the launching session's full id, when there is one */
  session?: string | null;
  /** the pid of the Claude process the run starts under (its terminal's, which keeps it across `/clear`), when found */
  claudePid?: number | null;
  /** optional on a restart: the id's earlier run's kind carries over */
  /** an old name (`builder`, `reviewer`) is accepted and stored as its new one */
  kind?: AgentKind | keyof typeof KIND_ALIASES;
  /** a standing agent (the backlog clerk): left out, it keeps the earlier run's value; false clears it */
  standing?: boolean;
  /** a fixer run fixing a failed deploy: recorded as `deploy_fix` on the start row */
  deployFix?: boolean;
  conflictFix?: boolean;
  rebase?: boolean;
  task: string;
  model?: string | null;
  effort?: string | null;
  repo?: string | null;
  branch?: string | null;
  pr?: number | string | null;
  cwd?: string | null;
  card?: string | null;
  /** with a card checked (ADR-25): no card named and none to carry over needs a card stored first (`mintedCard`), unless this says not to (ADR-27) */
  newCard?: boolean;
  /** the id of the card the caller already stored for the run this start would mint (ADR-29); required when the start mints */
  mintedCard?: string | null;
  /** what the run does on a card (`--role`): checked at start, and kept on the start row (a fixer's finish can carry an approval) */
  role?: AgentRole | null;
  /** `agent start NAME --resume`: another pass of a finished run of the same sid:name, on its card (no task needed; a landed or dropped card refuses) */
  resume?: boolean;
  /** the name of the earlier run of this session that this one retries: once this run is done, a failed one of that name is off the board */
  replaces?: string | null;
  /** a typed `--lane`: nothing reads a lane tag (a run's lane is its repo's), so it is refused beside a card and otherwise warned about */
  lane?: string | null;
  notes?: string | null;
  /** an editor's build slots (0..99, default 3; 0 starts no new cards); only an editor has them */
  slots?: number | string | null;
}

export interface StateInput extends Target {
  state: (typeof OPEN_STATES)[number];
  outcome?: string | null;
  findings?: number | string | null;
  notes?: string | null;
  /** a waiting hand-back's branch tip (handback.ts), kept on the state event for a later finish */
  result?: { commit?: string | null; branch?: string | null } | null;
  /** the Claude process the state comes from, like a beat's: a run that never beats follows a resume by it */
  claudePid?: number | null;
}

export interface BeatInput extends Target {
  n: number | string;
  of: number | string;
  step: string;
  note?: string | null;
  /** the Claude process the beat comes from: a run resumed under a new process (`claude --resume`) follows it */
  claudePid?: number | null;
}

export interface FinishInput extends Target {
  state?: (typeof END_STATES)[number];
  outcome?: string | null;
  result?: {
    commit?: string | null;
    pr?: number | string | null;
    branch?: string | null;
    card?: string | null;
  };
  findings?: number | string | null;
  notes?: string | null;
  /** told --no-commit (a planner or capped author): there is no commit to wait for, so the worktree is not read */
  noCommit?: boolean;
  /** called with the run and its result just before the finish row is written: where the caller writes what the result taught the card (its branch), so no board built between the two writes sees the card without it */
  beforeFinish?: (agent: LedgerAgent, result: AgentResult) => void;
}

/** The files the registry mirrors its events into as log lines, from the board settings. */
export interface Mirror {
  ledger: string | null;
  progress: string | null;
}

/** What the registry needs of a backlog card to check a run that names it (the backlog is a tier above the registry's, so the caller supplies it). */
export interface RunCardFacts {
  id: string;
  /** dropped or landed: no run may start on it */
  closed: 'dropped' | 'landed' | null;
  repo: string | null;
  branch: string | null;
  /** the checkout the card's work is in, when a link says (ADR-29): where a finish reads git */
  worktree?: string | null;
  /** an agent made the card (a start with no card stored it, ADR-29): its runs may name another card on finish */
  agentMade?: boolean;
}

export type CardLookup = (id: string) => RunCardFacts | null;

/** What the registry's concern modules use of the registry itself: its file, mirror and cards, and the write, the run lookup and the event base they share. */
export interface RegistryCore {
  file: string;
  mirror: Mirror;
  cards: CardLookup | null;
  agents(): LedgerAgent[];
  append(event: AgentEvent): LedgerAgent;
  base(kind: AgentEvent['op'], name: string, sid8: string, target: Target): AgentEvent;
  open(name: string, target: Target, warn?: (text: string) => void): LedgerAgent;
}
