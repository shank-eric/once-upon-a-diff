/**
 * The agent registry: `once-upon agent start|state|beat|finish` write events to <home>/agents.jsonl (events.ts says
 * what they mean). The store validates, finds the run an event belongs to, and, when the settings name a ledger or a
 * progress file, appends the matching line to it, so those files stay readable logs for people and scripts, written by
 * the CLI and not typed by hand. The board never reads them back. A mirror that fails never fails the write.
 */
import { RUN_NAME_MAX, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { agentId } from '@once-upon-a-diff/terms/ids';
import { appendAgentEvent } from '@once-upon-a-diff/adapters/stores/agents-file';
import { agentEventsIn } from '../events-file.ts';
import { appendLine } from '@once-upon-a-diff/adapters/stores/fs/lines';
import { checkWrite } from '@once-upon-a-diff/foundation/shared-files';
import { readAgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { strictAgentEvent } from '@once-upon-a-diff/contracts/files/strict';
import {
  beatLine,
  foldAgentEvents,
  ledgerLine,
  runIsLive,
  runIsOpen,
  type AgentEvent,
} from '../events.ts';
import { agentsFile } from '../read.ts';
import { clean, optional } from '@once-upon-a-diff/foundation/input';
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
import { wouldMint, start } from './start.ts';
import { sweep, autoFinish, endSessionRuns, type SweepLiveness } from './sweep.ts';
import { state, beat, beatOrLog, progressNote, setBranch, setCard, ack, left } from './state.ts';
import { finish } from './finish.ts';

/** The events that are no ledger line: a beat goes to the progress file, and a branch or card move or an ack tells nothing a run did. */
const NOT_LEDGER_LINES: ReadonlySet<string> = new Set(['beat', 'branch', 'card', 'ack', 'left']);

export class AgentRegistry {
  declare file: string;
  declare mirror: Mirror;
  declare cards: CardLookup | null;

  /**
   * `cards` turns on the checks a run that names a card gets (ADR-25): the card must exist and be open, repo and branch come
   * from the card, a critic needs a card, one author at a time per card, and a carded critic finishes with a findings count.
   * Without it the registry only records, as it did before.
   */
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
    try {
      // an editor is not an agent: a `[running]` line that never closes would read as a running agent in the ledger
      // (a branch or card move or an ack is not a line either: the ledger tells what a run did, and a move is not one of those)
      if (
        agent &&
        this.mirror.ledger &&
        !NOT_LEDGER_LINES.has(event.op) &&
        agent.kind !== 'editor'
      ) {
        appendLine(this.mirror.ledger, ledgerLine(event, agent));
      }
      if (this.mirror.progress && event.op === 'beat') {
        appendLine(this.mirror.progress, beatLine(event));
      }
    } catch {
      // the event is written: a view that can't be is not worth failing for
    }
    return agent as LedgerAgent;
  }

  /** For the no-open-run error: an open run of the name that was not searched (another session's, or stale) is named by its --sid. */
  private sidHint(name: string, searchedAll: boolean): string {
    const elsewhere = searchedAll
      ? this.agents().filter((one) => one.name === name && runIsOpen(one))
      : [];
    return elsewhere.length
      ? ` (an open run of ${name} exists in another session or is stale: pass --sid ${elsewhere.map((one) => one.sid).join(' or --sid ')})`
      : '';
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

  /**
   * The open run an event is for. With a sid, the exact `sid:name`; with a run id, only that run (the latest of the id: an
   * older one is over). With neither, a subagent calling beat may not know its launcher's session, so: runs that are not
   * stale (no event for STALE_MS), the caller's own session first (`prefer`, from CLAUDE_CODE_SESSION_ID), then the newest.
   * `warn` hears when another session has an open run of the name too.
   */
  open(name: string, target: Target, warn?: (text: string) => void): LedgerAgent {
    const wanted = optional(target.sid, 'the session id', SID_RE);
    const prefer = wanted ? null : optional(target.prefer, 'the session id', SID_RE);
    const nowMs = (target.at ?? new Date()).getTime();
    const runs = this.agents().filter(
      (one) =>
        one.name === name &&
        (!wanted || one.sid === wanted) &&
        (!target.run || one.run === target.run) &&
        (wanted || target.run ? runIsOpen(one) : runIsLive(one, nowMs)),
    );
    const rank = (one: LedgerAgent) => Number(one.sid === prefer);
    const best = [...runs].sort(
      (first, second) =>
        rank(second) - rank(first) ||
        (second.started?.getTime() ?? 0) - (first.started?.getTime() ?? 0),
    )[0];
    if (!best) {
      // only the caller's own session's finished run can be resumed (--resume finds no other)
      const own = wanted ?? prefer;
      const finished = this.agents().some(
        (one) => one.name === name && one.sid === own && !runIsOpen(one),
      );
      throw new Error(
        `no open run of ${name}${wanted ? ` for session ${wanted}` : ''}${target.run ? ` with run ${target.run}` : ''}: start it first${finished ? ` (if you were resumed to continue this work: \`agent start ${name} --resume\` keeps its card)` : ''}${this.sidHint(name, !wanted && !target.run)}`,
      );
    }
    if (runs.length > 1 && !wanted && best.sid !== prefer) {
      warn?.(
        `once-upon: ${runs.length} open runs named ${name}; using the newest (sid ${best.sid}). Pass --sid to pick one`,
      );
    }
    return best;
  }

  /**
   * Closes two kinds of run. First, a run whose Claude session is gone (`sessionGone`: its id is not in `liveSids`, the first 8
   * of each live session's id, and the Claude process it started under, recorded at start, is not in `claudePids`): any open run
   * but a story `review` (an editor, a standing helper, a question or plan run, a parent session's own run), `stopped` at now, outcome "its session ended", `--by auto-finish`, so a session that comes
   * back and reports on it replaces the end. An empty or absent list closes nothing: it is a scan that found nothing or could not
   * be trusted, not proof every session left. Second, the runs that have gone quiet: open and `running` or `fixing` (they owe
   * beats), with no event for STALE_MS, each by a `finish --state stopped --by sweep` so the ledger's last line for it closes.
   * Never a run parked on a person while its session lives (waiting, review or plan), a helper of any kind, a storyteller, a
   * researcher, a parent session's own run or an editor; only authors and critics are closed that way (SWEPT_KINDS).
   * A run with an entry in `lastWrite` (its transcript's last write, per `quietSign`) is instead ended QUIET_MS after its last sign of
   * life, `failed` by `auto-finish` (so its own later finish replaces it); one with none keeps the STALE_MS rule above.
   * Returns the runs it closed (or, with `dryRun`, would). Only the CLI calls it, on `agent start`, `agent sweep` and `card status`: a board read never writes.
   */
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

  /**
   * Ends the run of `sid:name` whose subagent has stopped without finishing it (the SubagentStop hook, `agent auto-finish`):
   * `finish --by auto-finish`: an author's or a critic's run (work that owes a commit or findings) is `failed`, outcome
   * "stopped without agent finish", so its card shows a failure and not a Done it never reported; any other kind (a helper,
   * researcher, storyteller) is `done`, outcome `auto-finished`. Only a run still `running` or `fixing`: never one parked on a
   * person (plan, waiting, review), one already over, a standing helper, an editor or a parent session's own run (`--self`),
   * which idle between requests by design. A later finish by the agent replaces this one (events.ts). Returns the run it ended, or null when it ended none.
   */
  autoFinish(sid: string, name: string): LedgerAgent | null {
    return autoFinish(this, sid, name);
  }

  /**
   * The SessionEnd hook's end (`agent end-session`): closes every run still open for the session `sid` (the first 8 of its
   * id), at once and not at the sweep's next look. Only a running or fixing run ends: one parked on a question, a plan check
   * or a story review waits for a person and stays open, as the sweep leaves it. Never an editor's run (an editor outlives its authors' sessions' end by design) or a
   * standing helper; a parent session's own run (`--self`) ends with its session as the sweep ends it. Each is finished
   * `stopped`, outcome "its session ended", `--by auto-finish`, so a resumed session's own later finish replaces it.
   * Returns the runs it closed.
   */
  endSessionRuns(sid: string, now: Date = new Date()): LedgerAgent[] {
    return endSessionRuns(this, sid, now);
  }

  /**
   * Whether `start(input)` would make a card for this run (and so the caller stores it first). False for an input the start
   * would refuse: nothing is made for it.
   */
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

  /**
   * `beat`, except that a beat with no open run to land on (the agent was never registered, or its run is over) still goes to
   * the progress file: the line is what the subagent panel shows, and a beat must not be lost for a missing registration.
   * Returns whether the beat landed on a run; the reason it did not is passed to `warn`. A beat that is not a beat still throws.
   */
  beatOrLog(name: string, input: BeatInput, warn?: (text: string) => void): boolean {
    return beatOrLog(this, name, input, warn);
  }

  /**
   * A line in the progress file only, for `name` (a heavy command's own note): no event, so the run's step and its sign of
   * life are untouched and a name with no open run (a deploy) warns of nothing. N/M is the open run's latest beat, else 1/1.
   * Nothing without a progress file; the caller swallows a failure.
   */
  progressNote(name: string, step: string, note: string): void {
    return progressNote(this, name, step, note);
  }

  /**
   * Moves the open run to another branch (its author renamed or switched it): the run's own `branch` is what the agent
   * registered, and the card's is what the board reads (ADR-25), so `backlog branch` calls this for each open run of the card.
   * The same branch writes nothing. A run that is over is refused, like any event.
   */
  setBranch(name: string, branch: string, target: Target = {}): LedgerAgent {
    return setBranch(this, name, branch, target);
  }

  /**
   * Moves one run, open or over, to another card (`backlog drop --into`): the card a run names is what the board reads (ADR-25), and
   * an event cannot be changed, so a move is its own event. A run with no run id cannot be named, so it is refused.
   */
  setCard(run: LedgerAgent, card: string, target: Target = {}): void {
    return setCard(this, run, card, target);
  }

  /**
   * Acknowledges a failed run (`agent ack`): the board stops counting it as failed, and nothing else about it changes. The latest
   * run of `sid:name` (several sessions with a failed run of the name need the sid). Only a failed run can be acked; an acked one is
   * left as it is. Returns the run, and whether this call acked it.
   */
  ack(name: string, input: Target = {}): { run: LedgerAgent; acked: boolean } {
    return ack(this, name, input);
  }

  /**
   * Marks a done critic's findings as left for the reader (`agent left`): the editor put them on the story as 'Agent review:'
   * comments instead of fixing them, so the card stops waiting in Agent checks. The latest critic run of `sid:name`; one that is
   * not a done critic with findings is refused. Returns the run, and whether this call marked it.
   */
  left(name: string, input: Target = {}): { run: LedgerAgent; marked: boolean } {
    return left(this, name, input);
  }

  /** Ends the run. Finishing a run that is already over is refused: a fix round is a new run (`agent start`). */
  finish(name: string, input: FinishInput = {}, warn?: (text: string) => void): LedgerAgent {
    return finish(this, name, input, warn);
  }
}

export { DEFAULT_SLOTS, flagsBesideCard, flagsBesideCardError, mintsCard } from './start.ts';
export type {
  BeatInput,
  RunCardFacts,
  CardLookup,
  FinishInput,
  Mirror,
  StartInput,
  StateInput,
} from './types.ts';
