/** A `start` begins a run and the earlier one is kept in `earlier`; an `auto-finish` end stands until the agent's own finish replaces it. */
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

/** Scripts outside this repo (the subagent status line, the iTerm status hook) read these lines with their own patterns: keep the format. */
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
