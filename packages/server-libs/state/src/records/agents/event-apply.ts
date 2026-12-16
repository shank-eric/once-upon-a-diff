import type { AgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { type LedgerAgent } from './ledger.ts';
import { movesWith, runIsOpen } from './run-clock.ts';

/** The run an event for a run, open or over, points at: the latest, or one of the earlier ones. */
function runNamedBy(agent: LedgerAgent | undefined, event: AgentEvent): LedgerAgent | undefined {
  return agent && (!event.run || event.run === agent.run)
    ? agent
    : agent?.earlier?.find((one) => one.run === event.run);
}

/** A run moved to another card, whatever state it is in: the move is not a sign of life, and changes nothing else. */
export function applyCard(agent: LedgerAgent | undefined, event: AgentEvent): void {
  const run = runNamedBy(agent, event);
  if (run && event.run && event.card) {
    // a finish that named the old card now names the new one (it is replaced, never changed: a restart copies a run's `result` by reference)
    if (movesWith(run.result?.card, run.card)) {
      run.result = { ...run.result, card: event.card };
    }
    run.card = event.card;
  }
}

/** A run, open or over, acknowledged: a mark and nothing else, no sign of life. One for a run still open is a mistake and changes nothing. */
export function applyAck(agent: LedgerAgent | undefined, event: AgentEvent, when: Date): void {
  const run = runNamedBy(agent, event);
  if (run && event.run && !runIsOpen(run)) {
    run.acked = when;
  }
}

/** A done run's findings left for the reader (`agent left`): a mark by the run it names; one for a run still open is a mistake and changes nothing. */
export function applyLeft(agent: LedgerAgent | undefined, event: AgentEvent, when: Date): void {
  const run = runNamedBy(agent, event);
  if (run && event.run && !runIsOpen(run)) {
    run.leftForReader = when;
  }
}

function applyBeat(agent: LedgerAgent, event: AgentEvent): void {
  agent.beat = {
    n: event.n ?? 0,
    of: event.of ?? 0,
    step: event.step ?? '',
    note: event.note ?? '',
  };
  // a run resumed under another process is that process's from now on, so a /clear there does not end it
  agent.claudePid = event.claudePid ?? agent.claudePid;
}

/** A rename moves the run's branch and nothing else: the run goes on, and `result` is what a finish recorded. */
function applyBranch(agent: LedgerAgent, event: AgentEvent): void {
  agent.branch = event.branch ?? agent.branch;
}

/** Running again starts a new round: the last count is not this one's. */
function roundFindings(agent: LedgerAgent, event: AgentEvent): LedgerAgent['findings'] {
  return event.state === 'running' ? null : (event.findings ?? agent.findings ?? null);
}

/** The stop was not the end after all: the hook's end and what it recorded are gone. */
function clearAutoFinish(agent: LedgerAgent): void {
  if (agent.autoFinished) {
    delete agent.autoFinished;
    delete agent.acked;
    delete agent.uncommitted;
    agent.result = null;
  }
}

/** A plan stop is remembered through the finish; any other state is a new round that is not a plan. */
function notePlan(agent: LedgerAgent, state: LedgerAgent['state']): void {
  if (state === 'plan') {
    agent.planned = true;
  } else if (state !== 'done' && state !== 'failed' && state !== 'stopped') {
    delete agent.planned;
  }
}

function holdCommit(agent: LedgerAgent, event: AgentEvent): void {
  if (event.state === 'waiting' && event.result?.commit) {
    agent.heldCommit = event.result.commit;
  } else {
    delete agent.heldCommit;
  }
}

function applyState(agent: LedgerAgent, event: AgentEvent, when: Date): void {
  agent.findings = roundFindings(agent, event);
  const state = event.state === 'review' ? 'waiting' : (event.state as LedgerAgent['state']);
  clearAutoFinish(agent);
  // like a beat: a run that never beats (a question run answered, an editor) follows the process it is resumed under
  agent.claudePid = event.claudePid ?? agent.claudePid;
  agent.state = state;
  delete agent.leftForReader; // a new state is a new round: the findings are decided again
  notePlan(agent, state);
  agent.review = event.state === 'review';
  holdCommit(agent, event);
  // running again (a plan checked, a fix begun) clears what the gate said
  agent.ended = state === 'running' ? null : when;
  agent.outcome = state === 'running' ? null : (event.outcome ?? null);
}

function applyFinish(agent: LedgerAgent, event: AgentEvent, when: Date): void {
  agent.findings = event.findings ?? agent.findings ?? null;
  agent.state = event.state as LedgerAgent['state'];
  delete agent.leftForReader;
  agent.review = false;
  agent.ended = when;
  agent.outcome = event.outcome ?? null;
  agent.result = event.result ?? null;
  if (event.uncommitted) {
    agent.uncommitted = true;
  } else {
    delete agent.uncommitted;
  }
  if (event.by === 'auto-finish') {
    agent.autoFinished = true;
  } else {
    delete agent.autoFinished;
  }
}

/** The events that change the latest run's fields but not its notes. */
const RUN_EVENTS: Record<string, (agent: LedgerAgent, event: AgentEvent) => void> = {
  beat: applyBeat,
  branch: applyBranch,
};

/** A state event, or a finish (any other op): both take the event's notes first. */
function applyEnding(agent: LedgerAgent, event: AgentEvent, when: Date): void {
  agent.notes = event.notes || agent.notes;
  if (event.op === 'state') {
    applyState(agent, event, when);
  } else {
    applyFinish(agent, event, when);
  }
}

export function applyRunEvent(agent: LedgerAgent, event: AgentEvent, when: Date): void {
  // a rename is not the agent working, so it is no sign of life
  if (event.op !== 'branch') {
    agent.lastEvent = when;
  }
  const apply = RUN_EVENTS[event.op];
  if (apply) {
    apply(agent, event);
  } else {
    applyEnding(agent, event, when);
  }
}

/** Whether the agent's own finish or state replaces the hook's auto-finish. */
export function replacesAutoFinish(agent: LedgerAgent, event: AgentEvent): boolean {
  // the agent's own finish after the hook's replaces it; any other event for a run that is over is ignored
  // (a later `state` does too: a planner or resumed agent parks as waiting, review or plan after the stop)
  return (
    (event.op === 'finish' || event.op === 'state') &&
    !!agent.autoFinished &&
    event.by !== 'auto-finish'
  );
}
