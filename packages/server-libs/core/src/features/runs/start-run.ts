/*
 * Starts a run on a card, in one place (ADR-25). The CLI's `agent start` parses its flags into a RunStartInput and calls this;
 * a later dispatch can call it with no CLI types. It owns everything that decides whether a start is allowed and what it is
 * stamped with: the role table, the flags a card refuses, the PR's head branch, the card's stamp, and the typed-repo warning.
 * Its parts: start-types, start-context, start-begin, start-branch, start-card-plan (the card plan, the registry's input) and start-after.
 *
 * Write order: a card this start makes (a run with no card is its own, ADR-27 and ADR-29) is stored first, then the run, then
 * what the run teaches an existing card. The registry refuses a start before it writes, so a refused start leaves an existing
 * card as it was, and a made one idle and hidden (nothing lists a card an agent made until it is adopted). The two files have two
 * locks and no lock spans both: if the stamp fails after the run is written, the error says so and names
 * `once-upon backlog branch`, which is idempotent and repairs it.
 */
import type { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { owningClaudePid } from '@once-upon-a-diff/adapters/claude-sessions/claude-processes';
import { trustedLiveness } from './live-sids.ts';
import { liveWrites } from './live-writes.ts';
import { runRegistry } from './registry.ts';
import { beginStart } from './start-begin.ts';
import { branchOfPr, stampOfBranch, warnTypedRepo } from './start-branch.ts';
import { planCard, registryStart, startInputOf } from './start-card-plan.ts';
import { relatedOf, settleStart } from './start-after.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { RunIo, RunStartInput, StartedRun } from './start-types.ts';

export type { RunStartInput, RunIo, StartedRun } from './start-types.ts';

async function sweepGone(
  home: string,
  registry: AgentRegistry,
  beforeSweep: LedgerAgent[],
  options: RunIo,
): Promise<void> {
  registry.sweep({
    ...(await (options.liveness ?? (() => trustedLiveness(home)))()),
    lastWrite: await liveWrites(home, beforeSweep),
  });
}

const claudePidOf = async (input: RunStartInput): Promise<number | null> =>
  input.session ? (input.claudePid ?? (await owningClaudePid())) : null;

export async function startRun(
  home: string,
  input: RunStartInput,
  options: RunIo = {},
): Promise<StartedRun> {
  const run = beginStart(home, input, options.warn ?? (() => {}));
  const registry = runRegistry(home, options.mirror);
  // read before the sweep: it stamps a long-dead run's end at now, which would make the run look active just now
  const beforeSweep = registry.agents();
  await sweepGone(home, registry, beforeSweep, options);
  const onPr = await branchOfPr(run, options);
  const { branch, pr } = onPr;
  const stamp = onPr.stamp ?? stampOfBranch(run);
  warnTypedRepo(run);
  const claudePid = await claudePidOf(input);
  const startInput = startInputOf(run, { branch, pr, claudePid });
  const plan = planCard(run, registry, startInput, branch);
  // looked up before the registry writes, so the run is not its own match; reported only once the start is accepted
  const related = relatedOf(run, beforeSweep, startInput, plan);
  const started = registryStart(run, registry, { startInput, plan, branch });
  return settleStart(run, { started, startInput, plan, stamp, branch, related });
}
