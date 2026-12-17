/** The marks on a run beside its state and beats: a branch or card move, the ack of a failed run, and the left mark of a critic's findings. */
import { CARD_BRANCH_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { optional } from '@once-upon-a-diff/foundation/input';
import { isCritic, type LedgerAgent } from '../ledger.ts';
import type { Target, RegistryCore } from './types.ts';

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

/** An event cannot be changed, so a move is its own event; a run with no run id cannot be named, so it is refused. */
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

export function ack(
  registry: RegistryCore,
  name: string,
  input: Target = {},
): { run: LedgerAgent; acked: boolean } {
  const wanted = optional(input.sid, 'the session id', SID_RE);
  const named = runsNamed(registry, name, wanted);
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
  return { run: runAfter(registry, run), acked: true };
}

export function left(
  registry: RegistryCore,
  name: string,
  input: Target = {},
): { run: LedgerAgent; marked: boolean } {
  const wanted = optional(input.sid, 'the session id', SID_RE);
  const named = runsNamed(registry, name, wanted);
  const sids = new Set(named.map((one) => one.sid));
  if (!wanted && sids.size > 1) {
    throw new Error(
      `${name} has runs in more than one session (${[...sids].join(', ')}): pass --sid to say which`,
    );
  }
  const run = named[0];
  requireCriticWithFindings(run, name);
  if (run.leftForReader) {
    return { run, marked: false };
  }
  if (!run.run) {
    throw new Error(`${name} has a run with no run id, so it cannot be marked`);
  }
  registry.append({ ...registry.base('left', name, run.sid, input), run: run.run });
  return { run: runAfter(registry, run), marked: true };
}

function requireCriticWithFindings(run: LedgerAgent, name: string): void {
  if (!isCritic(run)) {
    throw new Error(`only a critic's findings are left for the reader: ${name} is not a critic`);
  }
  if (run.state !== 'done') {
    throw new Error(`only a done critic run can be marked: ${name} is ${run.state}`);
  }
  if (!(run.findings && run.findings > 0)) {
    throw new Error(`${name} reported no findings, so there is nothing to leave for the reader`);
  }
}

function runsNamed(registry: RegistryCore, name: string, wanted: string | null): LedgerAgent[] {
  const named = registry
    .agents()
    .filter((one) => one.name === name && (!wanted || one.sid === wanted));
  if (!named.length) {
    throw new Error(`no run of ${name}${wanted ? ` for session ${wanted}` : ''}`);
  }
  return named;
}

function runAfter(registry: RegistryCore, run: LedgerAgent): LedgerAgent {
  return registry.agents().find((one) => one.sid === run.sid && one.name === run.name) ?? run;
}
