/** A run's state, beats, notes, branch and card moves, the ack, and the left mark. */
import { AGENT_NAME_RE, CARD_BRANCH_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { appendLine } from '@once-upon-a-diff/adapters/stores/fs/lines';
import { OPEN_STATES } from '@once-upon-a-diff/contracts/files/agent-states';
import { SHA_RE } from '@once-upon-a-diff/terms/text';
import { beatLine, runIsOpen } from '../events.ts';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import { isCritic, type LedgerAgent } from '../ledger.ts';
import type { Target, StateInput, BeatInput, RegistryCore } from './types.ts';

const STEP_PATTERN = /^[\w.-]{1,40}$/;

export function state(
  registry: RegistryCore,
  name: string,
  input: StateInput,
  warn?: (text: string) => void,
): LedgerAgent {
  if (!(OPEN_STATES as readonly string[]).includes(input.state)) {
    throw new Error(`the state must be one of ${OPEN_STATES.join(', ')}`);
  }
  let agent: LedgerAgent;
  try {
    agent = registry.open(name, input, warn);
  } catch (error) {
    // a state after the hook's auto-finish is accepted like a finish (the stop was not the end after all)
    const wanted = optional(input.sid, 'the session id', SID_RE);
    const prefer = wanted ? null : optional(input.prefer, 'the session id', SID_RE);
    const ended = registry
      .agents()
      .filter(
        (one) =>
          one.name === name &&
          one.autoFinished &&
          (!wanted || one.sid === wanted) &&
          (!input.run || one.run === input.run),
      );
    const own = ended.filter((one) => one.sid === prefer);
    const found = (own.length ? own : ended).sort(
      (first, second) => (second.ended?.getTime() ?? 0) - (first.ended?.getTime() ?? 0),
    )[0];
    if (!found) {
      throw error;
    }
    agent = found;
  }
  return registry.append({
    ...registry.base('state', name, agent.sid, input),
    run: agent.run ?? undefined,
    state: input.state,
    outcome: clean(input.outcome, 'the outcome') || null,
    findings: count(input.findings, 'the findings count'),
    notes: clean(input.notes, 'the notes path', 500) || null,
    ...(input.result?.commit ? { result: heldResult(input.result) } : {}),
    ...(input.claudePid ? { claudePid: input.claudePid } : {}),
  });
}

function heldResult(given: NonNullable<StateInput['result']>): { commit: string; branch?: string } {
  const commit = optional(given.commit, 'the commit', SHA_RE) as string;
  const branch = optional(given.branch, 'the branch', CARD_BRANCH_RE);
  return branch ? { commit, branch } : { commit };
}

export function beat(
  registry: RegistryCore,
  name: string,
  input: BeatInput,
  warn?: (text: string) => void,
): LedgerAgent {
  const total = count(input.of, 'the beat total', 99);
  const step = Number(input.n);
  const word = String(input.step ?? '');
  if (!total || !Number.isInteger(step) || step < 1 || step > total) {
    throw new Error('a beat is N/M (1 <= N <= M <= 99) and a one-word step');
  }
  if (!STEP_PATTERN.test(word)) {
    // The progress line reads `N/M STEP: NOTE`, with the step as one token, so a several-word step is refused.
    throw new Error(
      `the step is one word of letters, digits, . _ - (up to 40 characters), got '${word}'; the progress line reads N/M STEP: NOTE, so put the rest in the note: beat NAME N/M code "what you are doing"`,
    );
  }
  const agent = registry.open(name, input, warn);
  return registry.append({
    ...registry.base('beat', name, agent.sid, input),
    run: agent.run ?? undefined,
    n: step,
    of: total,
    step: word,
    note: clean(input.note, 'the note') || '',
    ...(input.claudePid ? { claudePid: input.claudePid } : {}),
  });
}

/**
 * `beat`, except that a beat with no open run to land on (the agent was never registered, or its run is over) still goes to
 * the progress file: the line is what the subagent panel shows, and a beat must not be lost for a missing registration.
 * Returns whether the beat landed on a run; the reason it did not is passed to `warn`. A beat that is not a beat still throws.
 */
export function beatOrLog(
  registry: RegistryCore,
  name: string,
  input: BeatInput,
  warn?: (text: string) => void,
): boolean {
  if (!AGENT_NAME_RE.test(name)) {
    throw new Error('the name is one word of letters, digits, . _ -');
  }
  try {
    beat(registry, name, input, warn);
    return true;
  } catch (err) {
    if (!(err as Error).message.startsWith('no open run')) {
      throw err;
    }
    if (registry.mirror.progress) {
      appendLine(
        registry.mirror.progress,
        beatLine({
          name,
          n: Number(input.n),
          of: Number(input.of),
          step: input.step,
          note: clean(input.note, 'the note') || '',
          at: (input.at ?? new Date()).toISOString(),
        }),
      );
    }
    warn?.(
      `once-upon: ${(err as Error).message}${registry.mirror.progress ? '; the beat is in the progress file only' : ''}`,
    );
    return false;
  }
}

/**
 * A line in the progress file only, for `name` (a heavy command's own note): no event, so the run's step and its sign of
 * life are untouched and a name with no open run (a deploy) warns of nothing. N/M is the open run's latest beat, else 1/1.
 * Nothing without a progress file; the caller swallows a failure.
 */
export function progressNote(
  registry: RegistryCore,
  name: string,
  step: string,
  note: string,
): void {
  if (!registry.mirror.progress) {
    return;
  }
  const run = registry.agents().find((one) => one.name === name && runIsOpen(one));
  appendLine(
    registry.mirror.progress,
    beatLine({
      name,
      n: run?.beat?.n ?? 1,
      of: run?.beat?.of ?? 1,
      step,
      note: clean(note, 'the note') || '',
      at: new Date().toISOString(),
    }),
  );
}

/**
 * Moves the open run to another branch (its author renamed or switched it): the run's own `branch` is what the agent
 * registered, and the card's is what the board reads (ADR-25), so `backlog branch` calls this for each open run of the card.
 * The same branch writes nothing. A run that is over is refused, like any event.
 */
export function setBranch(
  registry: RegistryCore,
  name: string,
  branch: string,
  target: Target = {},
): LedgerAgent {
  const next = optional(branch, 'the branch', CARD_BRANCH_RE);
  if (!next) {
    throw new Error('a branch is needed');
  }
  const agent = registry.open(name, target);
  if (agent.branch === next) {
    return agent;
  }
  return registry.append({
    ...registry.base('branch', name, agent.sid, target),
    run: agent.run ?? undefined,
    branch: next,
  });
}

/**
 * Moves one run, open or over, to another card (`backlog drop --into`): the card a run names is what the board reads (ADR-25), and
 * an event cannot be changed, so a move is its own event. A run with no run id cannot be named, so it is refused.
 */
export function setCard(
  registry: RegistryCore,
  run: LedgerAgent,
  card: string,
  target: Target = {},
): void {
  if (!run.run) {
    throw new Error(
      `${run.name} has a run with no run id, so it cannot be moved: finish it, then drop the card by hand`,
    );
  }
  registry.append({
    ...registry.base('card', run.name, run.sid, target),
    run: run.run,
    card,
  });
}

/**
 * Acknowledges a failed run (`agent ack`): the board stops counting it as failed, and nothing else about it changes. The latest
 * run of `sid:name` (several sessions with a failed run of the name need the sid). Only a failed run can be acked; an acked one is
 * left as it is. Returns the run, and whether this call acked it.
 */
export function ack(
  registry: RegistryCore,
  name: string,
  input: Target = {},
): { run: LedgerAgent; acked: boolean } {
  const wanted = optional(input.sid, 'the session id', SID_RE);
  const named = registry
    .agents()
    .filter((one) => one.name === name && (!wanted || one.sid === wanted));
  if (!named.length) {
    throw new Error(`no run of ${name}${wanted ? ` for session ${wanted}` : ''}`);
  }
  const sids = new Set(named.filter((one) => one.state === 'failed').map((one) => one.sid));
  if (!wanted && sids.size > 1) {
    throw new Error(
      `${name} has a failed run in more than one session (${[...sids].join(', ')}): pass --sid to say which to acknowledge`,
    );
  }
  const run = named.find((one) => one.state === 'failed');
  if (!run) {
    throw new Error(`only a failed run is acknowledged: ${name} is ${named[0].state}`);
  }
  if (run.acked) {
    return { run, acked: false };
  }
  if (!run.run) {
    throw new Error(`${name} has a run with no run id, so it cannot be acknowledged`);
  }
  registry.append({ ...registry.base('ack', name, run.sid, input), run: run.run });
  return {
    run: registry.agents().find((one) => one.sid === run.sid && one.name === name) ?? run,
    acked: true,
  };
}

/**
 * Marks a done critic's findings as left for the reader (`agent left`): the editor put them on the story as 'Agent review:'
 * comments instead of fixing them, so the card stops waiting in Agent checks. The latest run of `sid:name` (several sessions
 * need the sid). Only a done critic with findings can be marked; a marked one is left as it is.
 */
export function left(
  registry: RegistryCore,
  name: string,
  input: Target = {},
): { run: LedgerAgent; marked: boolean } {
  const wanted = optional(input.sid, 'the session id', SID_RE);
  const named = registry
    .agents()
    .filter((one) => one.name === name && (!wanted || one.sid === wanted));
  if (!named.length) {
    throw new Error(`no run of ${name}${wanted ? ` for session ${wanted}` : ''}`);
  }
  const sids = new Set(named.map((one) => one.sid));
  if (!wanted && sids.size > 1) {
    throw new Error(
      `${name} has runs in more than one session (${[...sids].join(', ')}): pass --sid to say which`,
    );
  }
  const run = named[0];
  if (!isCritic(run)) {
    throw new Error(`only a critic's findings are left for the reader: ${name} is not a critic`);
  }
  if (run.state !== 'done') {
    throw new Error(`only a done critic run can be marked: ${name} is ${run.state}`);
  }
  if (!(run.findings && run.findings > 0)) {
    throw new Error(`${name} reported no findings, so there is nothing to leave for the reader`);
  }
  if (run.leftForReader) {
    return { run, marked: false };
  }
  if (!run.run) {
    throw new Error(`${name} has a run with no run id, so it cannot be marked`);
  }
  registry.append({ ...registry.base('left', name, run.sid, input), run: run.run });
  return {
    run: registry.agents().find((one) => one.sid === run.sid && one.name === name) ?? run,
    marked: true,
  };
}
