/** Closing the runs that have gone quiet: the sweep, the hook's auto-finish and a session's end. */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { isSweptRunState } from '@once-upon-a-diff/terms/run-states';
import { lastActivity } from '../ledger.ts';
import { endsWithItsSession, quietSign } from '../auto-end.ts';
import { livenessKey } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { STALE_MS, QUIET_MS } from '../events.ts';
import type { LedgerAgent } from '../ledger.ts';
import { endedByQuiet, keptCommit } from './auto-finish.ts';
import { finish } from './finish.ts';
import type { RegistryCore } from './types.ts';

/** A helper idles between requests, and the board drops a working storyteller after STORYTELLER_STALE_MS (board/stages/agents.ts): neither is swept. */
const SWEPT_KINDS: (LedgerAgent['kind'] & string)[] = ['author', 'critic'];

/** What a sweep knows of who is alive: the first 8 of each live session's id, and the pids of the running Claude processes. */
export interface SweepLiveness {
  liveSids?: readonly string[];
  claudePids?: ReadonlySet<number> | null;
  /** every run in the ledger: a run is also kept by the process of any run that started in its session (a resume's new process beats there) */
  agents?: readonly LedgerAgent[];
}

/** The process decides, not the id: a terminal's `/clear` gives it a new id while its process stays. */
export function sessionGone(
  agent: LedgerAgent,
  { liveSids, claudePids, agents }: SweepLiveness,
): boolean {
  const started = agent.session?.slice(0, 8) || agent.sid;
  if (
    !endsWithItsSession(agent) ||
    !liveSids?.length ||
    !claudePids ||
    liveSids.includes(started)
  ) {
    return false;
  }
  const pids = sessionPids(agent, agents);
  return pids.length ? !pids.some((pid) => claudePids.has(pid)) : isSelfName(agent.name);
}

/** A beat records the process it comes from, so after `claude --resume` a sibling's beat names the new process. */
function sessionPids(agent: LedgerAgent, agents: readonly LedgerAgent[] = []): number[] {
  const own = agents.filter((one) => one.sid === agent.sid).map((one) => one.claudePid);
  return [...new Set([agent.claudePid, ...own].filter((pid): pid is number => !!pid))];
}

/** A parent session's own run beats no one while it works, so it is never quiet: it ends only with its session (`sessionGone`). */
function sweepSpares(agent: LedgerAgent, now: Date, transcript: number | null): boolean {
  if (
    isSelfName(agent.name) ||
    !isSweptRunState(agent.state) ||
    !SWEPT_KINDS.includes(agent.kind as never) ||
    agent.standing
  ) {
    return true;
  }
  const sign = lastActivity(agent)?.getTime() ?? now.getTime();
  return transcript === null
    ? now.getTime() - sign <= STALE_MS
    : now.getTime() - transcript <= QUIET_MS;
}

/** Closes runs of a gone session and runs gone quiet (ADR-26); only the CLI calls it, so a board read never writes. */
export function sweep(
  registry: RegistryCore,
  options: SweepLiveness & {
    at?: Date;
    dryRun?: boolean;
    /** The adapter's last transcript write per run (ms, keyed `sid:name`): an author or critic with an entry is judged by QUIET_MS, one without by STALE_MS. */
    lastWrite?: ReadonlyMap<string, number>;
  } = {},
): LedgerAgent[] {
  const now = options.at ?? new Date();
  const swept: LedgerAgent[] = [];
  const agents = registry.agents();
  const known = { ...options, agents };
  for (const agent of agents) {
    if (sweepOne(registry, agent, now, known)) {
      swept.push(agent);
    }
  }
  return swept;
}

/** Judges one run (a gone session's, then the quiet rule): whether the sweep closed it (or, with `dryRun`, would). */
function sweepOne(
  registry: RegistryCore,
  agent: LedgerAgent,
  now: Date,
  options: Parameters<typeof sweep>[1] & {},
): boolean {
  if (sessionGone(agent, options)) {
    return !!options.dryRun || endSessionGone(registry, agent, now);
  }
  const judged =
    !isSelfName(agent.name) && SWEPT_KINDS.includes(agent.kind as never) && !agent.standing;
  const transcript = judged ? quietSign(agent, options.lastWrite?.get(livenessKey(agent))) : null;
  if (sweepSpares(agent, now, transcript)) {
    return false;
  }
  return !!options.dryRun || sweepEnd(registry, agent, transcript, now);
}

/** Closes one swept run: false when another writer closed it first (the run is over either way). */
export function sweepEnd(
  registry: RegistryCore,
  agent: LedgerAgent,
  transcript: number | null,
  now: Date,
): boolean {
  try {
    finish(registry, agent.name, {
      sid: agent.sid,
      run: agent.run,
      ...(transcript === null
        ? {
            state: 'stopped' as const,
            outcome: 'no sign of life for 24 hours',
            by: 'sweep',
            at: now,
            ...keptCommit(agent),
          }
        : {
            ...endedByQuiet(agent),
            // auto-finish, not sweep: the run's own later finish replaces it, so a live run judged dead is never locked out
            by: 'auto-finish',
            at: new Date(transcript + QUIET_MS),
          }),
    });
    return true;
  } catch {
    return false;
  }
}

/** Closes a run whose session is gone, `stopped` at now by auto-finish: false when another writer closed it first (over either way). */
function endSessionGone(registry: RegistryCore, agent: LedgerAgent, now: Date): boolean {
  try {
    finish(registry, agent.name, {
      sid: agent.sid,
      run: agent.run,
      state: 'stopped',
      outcome: 'its session ended',
      by: 'auto-finish',
      at: now,
      ...keptCommit(agent),
    });
    return true;
  } catch {
    return false;
  }
}

/** Only a running or fixing run ends: one parked for a person stays open, as does an editor's or a standing helper's. */
export function endSessionRuns(
  registry: RegistryCore,
  sid: string,
  now: Date = new Date(),
): LedgerAgent[] {
  const ended: LedgerAgent[] = [];
  for (const agent of registry.agents()) {
    if (
      agent.sid !== sid ||
      !isSweptRunState(agent.state) ||
      agent.kind === 'editor' ||
      agent.standing
    ) {
      continue;
    }
    if (endSessionGone(registry, agent, now)) {
      ended.push(agent);
    }
  }
  return ended;
}
