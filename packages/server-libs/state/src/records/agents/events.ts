/**
 * Registered agents: the events `once-upon agent start|state|beat|finish` append to <home>/agents.jsonl, and how they
 * fold into the board's agents (LedgerAgent). Nothing here is parsed from prose: a kind, a state, a time and a result
 * are fields. The format (AgentEvent) is the contracts package's: contracts/src/files/schemas.ts.
 * ledgerLine and beatLine write each event as a log line for people and scripts (registry.ts).
 *
 *   {op:'start',  v, id, sid8, session, name, at, by, run, kind, role, standing, task, model, effort, repo, branch, tip, pr, cwd, card, replaces, notes}
 *   {op:'state',  ..., state: running|waiting|review|plan|fixing, outcome, findings, notes, result: {commit, branch} on a waiting hand-back}
 *   {op:'beat',   ..., n, of, step, note}                 also the heartbeat: it counts as the agent's last sign of life
 *   {op:'branch', ..., run, branch}                       the open run's branch moved (a rename)
 *   {op:'card',   ..., run, card}                         a run, open or over, moved to another card (`backlog drop --into`)
 *   {op:'left',   ..., run}                              a done critic's findings were left for the reader as 'Agent review:' comments (`agent left`): row 4 stops holding the card
 *   {op:'ack',    ..., run}                               a failed run, open or over, was acknowledged (`agent ack`): the board stops counting it as failed
 *   {op:'finish', ..., state: done|failed|stopped, outcome, result: {commit, pr, branch, card}, findings, notes}
 *
 * A finish by `auto-finish` (the SubagentStop hook) is the run's end until the agent's own finish: that one replaces it (autoFinished).
 * `id` is `<sid8>:<name>`: the launching session's first 8 characters and the agent's name (agentKey). A `start` begins a
 * run; the other events belong to the latest run of the id. A `start` after a run began a new run, and the earlier
 * run is kept in `earlier` as it stood. Fields the fold does not know are ignored, so later cards can add them.
 * Pure: the store (registry.ts) reads and writes.
 */
import { jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import {
  KIND_ALIASES,
  readAgentEvent,
  type AgentEvent,
} from '@once-upon-a-diff/contracts/files/schemas';
import { ledgerTime, type LedgerAgent } from './ledger.ts';
import {
  applyAck,
  applyCard,
  applyLeft,
  applyRunEvent,
  replacesAutoFinish,
} from './event-apply.ts';
import { applyStart } from './event-start.ts';
import type { Agents } from './event-start.ts';
import { takesEvent } from './run-clock.ts';

export { KIND_ALIASES, type AgentEvent };
export { canonicalKind, HOOK_ROW_BY } from './event-start.ts';
export {
  QUIET_MS,
  STALE_MS,
  STORYTELLER_STALE_MS,
  isTestingHelper,
  movesWith,
  runIsLive,
  runIsOpen,
  runIsOpenOffReview,
  runIsStale,
  runIsWorking,
  runIsWorkingLive,
  staleAfterMs,
  takesEvent,
} from './run-clock.ts';

/** The events in a file's text, in order. Lines that aren't events are skipped. */
export function parseAgentEvents(text: string): AgentEvent[] {
  return jsonLines(text).flatMap((value) => readAgentEvent(value) ?? []);
}

/** The agents the events tell, one per id with its latest run, runs before it in `earlier`. */
export function foldAgentEvents(events: AgentEvent[]): LedgerAgent[] {
  const agents: Agents = new Map();
  for (const event of events) {
    const when = new Date(event.at);
    const agent = agents.get(event.id);
    if (event.op === 'start') {
      applyStart(agents, event, when);
    } else if (event.op === 'card') {
      applyCard(agent, event);
    } else if (event.op === 'ack') {
      applyAck(agent, event, when);
    } else if (event.op === 'left') {
      applyLeft(agent, event, when);
    } else if (agent && takesEvent(agent, event.run, replacesAutoFinish(agent, event))) {
      // an event names its run: one for a run that is not the latest (a restarted agent's old beats and finish) is not this run's
      applyRunEvent(agent, event, when);
    }
  }
  return [...agents.values()];
}

/** Text safe inside a ledger line: its parts are split on " — ". */
const flat = (text: string | null | undefined) => (text ?? '').replace(/\s+—\s+/g, ' - ').trim();

function runningLine(event: AgentEvent, agent: LedgerAgent, head: string): string {
  const model = agent.model ? ` (${agent.model})` : '';
  const began = ledgerTime(agent.started ?? new Date(event.at));
  return `- [running] ${head}${model} — ${flat(agent.task)} — started ${began}`;
}

function fixingOutcome(event: AgentEvent, state: string): string | null | undefined {
  const { outcome } = event;
  if (state === 'fixing' && event.findings != null && !/\d+\s+findings?/i.test(outcome ?? '')) {
    return `${event.findings} findings${outcome ? `: ${outcome}` : ''}`;
  }
  return outcome;
}

/**
 * The ledger line for what an event did to its run, so the ledger file stays a readable log. Scripts outside this repo
 * (the subagent status line, the iTerm status hook) read these lines with their own patterns: keep the format.
 * `agent` is the run after the event.
 */
export function ledgerLine(event: AgentEvent, agent: LedgerAgent): string {
  const head = `sid:${event.sid8} ${event.name}`;
  const time = ledgerTime(new Date(event.at));
  const tail = (outcome: string | null | undefined) =>
    [outcome ? flat(outcome) : '', agent.notes ?? ''].filter(Boolean).join(' — ');
  if (event.op === 'start' || (event.op === 'state' && event.state === 'running')) {
    return runningLine(event, agent, head);
  }
  const state = event.state === 'review' ? 'review' : (event.state as string);
  const rest = tail(fixingOutcome(event, state));
  return `- [${state}] ${head} — ${time}${rest ? ` — ${rest}` : ''}`;
}

/** The progress line for a beat (`once-upon beat` and `agent beat` write this one form). */
export function beatLine(
  event: Pick<AgentEvent, 'at' | 'name' | 'n' | 'of' | 'step' | 'note'>,
): string {
  const time = ledgerTime(new Date(event.at)).replace(/ ET,.*$/, '');
  const note = event.note ? `: ${event.note}` : '';
  return `- ${time} ${event.name} ${event.n}/${event.of} ${event.step}${note}`;
}
