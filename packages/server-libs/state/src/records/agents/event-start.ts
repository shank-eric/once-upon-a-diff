import { KIND_ALIASES, type AgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { AGENT_KINDS, type AgentKind } from './agent-types.ts';
import { type LedgerAgent } from './ledger.ts';
import { runIsOpen } from './run-clock.ts';

/** The canonical kind for a stored or typed value (an alias reads as its new name), or null when it is none. */
export function canonicalKind(raw: unknown): AgentKind | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const kind = Object.hasOwn(KIND_ALIASES, raw)
    ? KIND_ALIASES[raw as keyof typeof KIND_ALIASES]
    : raw;
  return (AGENT_KINDS as readonly string[]).includes(kind) ? (kind as AgentKind) : null;
}

/** The `by` of a start row the hook opened for an unregistered subagent (core/features/runs/auto-beat.ts). */
export const HOOK_ROW_BY = 'auto-start';

export type Agents = Map<string, LedgerAgent>;

/** A run left open when the next one starts is over. */
function closedBefore(agent: LedgerAgent, when: Date): LedgerAgent {
  const before: LedgerAgent = { ...agent, earlier: undefined };
  if (runIsOpen(before)) {
    before.state = 'stopped';
    before.review = false;
    before.ended = when;
  }
  return before;
}

const modelFacts = (event: AgentEvent): Pick<LedgerAgent, 'model' | 'modelName' | 'task'> => ({
  model: [event.model, event.effort].filter(Boolean).join(', ') || null,
  modelName: event.model || null,
  task: event.task ?? null,
});

const runFacts = (
  event: AgentEvent,
): Pick<LedgerAgent, 'notes' | 'run' | 'session' | 'claudePid' | 'kind' | 'role' | 'standing'> => ({
  notes: event.notes ?? null,
  run: event.run ?? null,
  session: event.session ?? null,
  claudePid: event.claudePid ?? null,
  kind: canonicalKind(event.kind),
  role: event.role ?? null,
  standing: event.standing === true,
});

function runMarks(event: AgentEvent): Partial<LedgerAgent> {
  return {
    ...(event.deploy_fix === true ? { deployFix: true } : {}),
    ...(event.conflict_fix === true ? { conflictFix: true } : {}),
    ...(event.rebase === true ? { rebase: true } : {}),
    ...(event.by === HOOK_ROW_BY ? { hookRow: true as const } : {}),
  };
}

const whereFacts = (
  event: AgentEvent,
): Pick<LedgerAgent, 'repo' | 'branch' | 'tip' | 'pr' | 'cwd' | 'card' | 'replaces' | 'slots'> => ({
  repo: event.repo ?? null,
  branch: event.branch ?? null,
  tip: event.tip ?? null,
  pr: event.pr ?? null,
  cwd: event.cwd ?? null,
  card: event.card ?? null,
  replaces: event.replaces ?? null,
  slots: event.slots ?? null,
});

function startedAgent(event: AgentEvent, when: Date, earlier: LedgerAgent[]): LedgerAgent {
  return {
    sid: event.sid8,
    name: event.name,
    state: 'running',
    review: false,
    ...modelFacts(event),
    started: when,
    ended: null,
    outcome: null,
    ...runFacts(event),
    ...runMarks(event),
    ...whereFacts(event),
    result: null,
    findings: null,
    beat: null,
    lastEvent: when,
    ...(earlier.length ? { earlier } : {}),
  };
}

export function applyStart(agents: Agents, event: AgentEvent, when: Date): void {
  const agent = agents.get(event.id);
  const earlier = agent ? [...(agent.earlier ?? [])] : [];
  if (agent) {
    earlier.push(closedBefore(agent, when));
  }
  agents.set(event.id, startedAgent(event, when, earlier));
}
