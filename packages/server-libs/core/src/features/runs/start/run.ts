// Two files, two locks, none spanning both: a card this start makes is stored first, then the run, then the stamp on an old card.
// A stamp that fails after the run is written names `once-upon backlog branch`, which is idempotent and repairs it.
import type { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { owningClaudePid } from '@once-upon-a-diff/adapters/claude-sessions/claude-processes';
import { trustedLiveness } from '../live-sids.ts';
import { liveWrites } from '../live-writes.ts';
import { runRegistry } from '../registry.ts';
import { beginStart } from './start-begin.ts';
import { branchOfPr, stampOfBranch, warnTypedRepo } from './branch.ts';
import { planCard, registryStart, startInputOf } from './card-plan.ts';
import { relatedOf, settleStart } from './start-after.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { RunIo, RunStartInput, StartedRun } from './types.ts';

export type { RunStartInput, RunIo, StartedRun } from './types.ts';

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
