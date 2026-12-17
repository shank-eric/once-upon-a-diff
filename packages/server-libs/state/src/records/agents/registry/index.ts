import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import { agentId } from '@once-upon-a-diff/terms/ids';
import { appendAgentEvent } from '@once-upon-a-diff/adapters/stores/agents-file';
import { agentEventsIn } from '../events-file.ts';
import { checkWrite } from '@once-upon-a-diff/foundation/shared-files';
import { readAgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { strictAgentEvent } from '@once-upon-a-diff/contracts/files/strict';
import { foldAgentEvents, type AgentEvent } from '../events.ts';
import { agentsFile } from '../read.ts';
import { clean } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import type {
  Target,
  StartInput,
  StateInput,
  BeatInput,
  FinishInput,
  Mirror,
  CardLookup,
} from './types.ts';
import { mirrorEvent } from './mirror.ts';
import { openRun } from './open.ts';
import { wouldMint, start } from './start.ts';
import { sweep, endSessionRuns, type SweepLiveness } from './sweep.ts';
import { autoFinish } from './auto-finish.ts';
import { state, beat, beatOrLog, progressNote } from './state.ts';
import { setBranch, setCard, ack, left } from './marks.ts';
import { finish } from './finish.ts';

export class AgentRegistry {
  declare file: string;
  declare mirror: Mirror;
  declare cards: CardLookup | null;

  /** `cards` turns on the checks a run naming a card gets (ADR-25); without it the registry only records. */
  constructor(
    home: string,
    mirror: Mirror = { ledger: null, progress: null },
    cards: CardLookup | null = null,
  ) {
    this.file = agentsFile(home);
    this.mirror = mirror;
    this.cards = cards;
  }

  events(): AgentEvent[] {
    return agentEventsIn(this.file);
  }

  /** Every agent the events tell, with its latest run. */
  agents(): LedgerAgent[] {
    return foldAgentEvents(this.events());
  }

  /** Writes the event, then its log lines. Returns the run after the event. */
  append(event: AgentEvent): LedgerAgent {
    const line = { v: 1, ...event };
    checkWrite(this.file, line, readAgentEvent, strictAgentEvent);
    appendAgentEvent(this.file, line);
    const agent = foldAgentEvents(this.events()).find(
      (one) => agentId(one.sid, one.name) === event.id,
    );
    mirrorEvent(this.mirror, event, agent);
    return agent as LedgerAgent;
  }

  base(kind: AgentEvent['op'], name: string, sid8: string, target: Target): AgentEvent {
    return {
      op: kind,
      id: agentId(sid8, name),
      sid8,
      name,
      at: (target.at ?? new Date()).toISOString(),
      by: clean(target.by, 'the name', RUN_NAME_MAX) || 'cli',
    };
  }

  /** With neither sid nor run id a subagent may not know its launcher's session: the caller's own session first (`prefer`), then the newest not-stale run. */
  open(name: string, target: Target, warn?: (text: string) => void): LedgerAgent {
    return openRun(this, name, target, warn);
  }

  /** Only the CLI calls it, so a board read never writes (sweep.ts). */
  sweep(
    options: SweepLiveness & {
      at?: Date;
      dryRun?: boolean;
      /** The adapter's last transcript write per run (ms, keyed `sid:name`): an author or critic with an entry is judged by QUIET_MS, one without by STALE_MS. */
      lastWrite?: ReadonlyMap<string, number>;
    } = {},
  ): LedgerAgent[] {
    return sweep(this, options);
  }

  autoFinish(sid: string, name: string): LedgerAgent | null {
    return autoFinish(this, sid, name);
  }

  endSessionRuns(sid: string, now: Date = new Date()): LedgerAgent[] {
    return endSessionRuns(this, sid, now);
  }

  wouldMint(input: StartInput): boolean {
    return wouldMint(this, input);
  }

  /** Registers a run. The checks and the append are one step under the log's lock: two starts at once see each other (one open author per card). */
  start(
    input: StartInput,
    warn?: (text: string) => void,
  ): { id: string; run: string; card: string | null } {
    return start(this, input, warn);
  }

  state(name: string, input: StateInput, warn?: (text: string) => void): LedgerAgent {
    return state(this, name, input, warn);
  }

  beat(name: string, input: BeatInput, warn?: (text: string) => void): LedgerAgent {
    return beat(this, name, input, warn);
  }

  beatOrLog(name: string, input: BeatInput, warn?: (text: string) => void): boolean {
    return beatOrLog(this, name, input, warn);
  }

  progressNote(name: string, step: string, note: string): void {
    return progressNote(this, name, step, note);
  }

  setBranch(name: string, branch: string, target: Target = {}): LedgerAgent {
    return setBranch(this, name, branch, target);
  }

  setCard(run: LedgerAgent, card: string, target: Target = {}): void {
    return setCard(this, run, card, target);
  }

  ack(name: string, input: Target = {}): { run: LedgerAgent; acked: boolean } {
    return ack(this, name, input);
  }

  left(name: string, input: Target = {}): { run: LedgerAgent; marked: boolean } {
    return left(this, name, input);
  }

  /** Ends the run. Finishing a run that is already over is refused: a fix round is a new run (`agent start`). */
  finish(name: string, input: FinishInput = {}, warn?: (text: string) => void): LedgerAgent {
    return finish(this, name, input, warn);
  }
}

export { DEFAULT_SLOTS } from './start.ts';
export { flagsBesideCard, flagsBesideCardError, mintsCard } from './start-card.ts';
export type {
  BeatInput,
  RunCardFacts,
  CardLookup,
  FinishInput,
  Mirror,
  StartInput,
  StateInput,
} from './types.ts';
