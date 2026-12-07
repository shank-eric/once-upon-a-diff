/** Closing the runs that have gone quiet: the sweep, the hook's auto-finish and a session's end. */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { isSweptRunState } from '@once-upon-a-diff/terms/run-states';
import { lastActivity } from '../ledger.ts';
import {
  canAutoEnd,
  endOfStopped,
  endsWithItsSession,
  finishedItsBeats,
  quietSign,
} from '../auto-end.ts';
import type { AgentResult } from '../agent-types.ts';
import { madeAboveBase } from '../made.ts';
import { livenessKey } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { STALE_MS, QUIET_MS } from '../events.ts';
import type { LedgerAgent } from '../ledger.ts';
import { finish } from './finish.ts';
import type { RegistryCore } from './types.ts';

/**
 * The kinds a sweep closes: work and check runs (an author's, a critic's), which beat. A helper of any kind is never swept: it
 * idles between requests, and the live editor skill still registers the editor as one. A storyteller is not swept either: the board
 * drops its gate when it has been silent for STALE_MS (board/stages/agents.ts).
 */
const SWEPT_KINDS: (LedgerAgent['kind'] & string)[] = ['author', 'critic'];

/** What a sweep knows of who is alive: the first 8 of each live session's id, and the pids of the running Claude processes. */
export interface SweepLiveness {
  liveSids?: readonly string[];
  claudePids?: ReadonlySet<number> | null;
  /** every run in the ledger: a run is also kept by the process of any run that started in its session (a resume's new process beats there) */
  agents?: readonly LedgerAgent[];
}

/**
 * Whether a run's Claude session is gone: it is one that ends with its session (`endsWithItsSession`), the scan is trusted (a
 * non-empty `liveSids` and a process list: an empty or absent one is a scan that found nothing or could not be trusted, not proof
 * every session left), the id of the session that started it is not live and the Claude process it started under is not running.
 * The process decides, not the id: a terminal's `/clear` gives it a new id while its process stays, and the programs it started
 * (an MCP server, a bridge) neither prove it alive nor, left behind, keep a dead one so. A run with no recorded process (an
 * older run) is judged by the id alone only when it is a parent session's own run; any other is left.
 */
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

/**
 * The Claude processes known for a run's session: its own, and those of the runs that started in the same session (a beat records
 * the process it comes from, so after `claude --resume` a sibling that beats names the new process). A run that never beats (an
 * editor, a `--self` run, a question run) is kept by them across a resume then `/clear`.
 */
function sessionPids(agent: LedgerAgent, agents: readonly LedgerAgent[] = []): number[] {
  const own = agents.filter((one) => one.sid === agent.sid).map((one) => one.claudePid);
  return [...new Set([agent.claudePid, ...own].filter((pid): pid is number => !!pid))];
}

/**
 * Whether the quiet rule leaves a run alone. A parent session's own run beats no one while it works, so it is never quiet: it
 * ends only with its session (`sessionGone`). Any other run is left while it is parked, not an author or critic, standing, or
 * heard from lately.
 */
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

/**
 * Closes two kinds of run. First, a run whose Claude session is gone (`sessionGone`: its id is missing from a non-empty,
 * trusted `liveSids` and its Claude process is not running): any open run but a story `review` (an editor, a standing helper, a question or a plan run, a parent
 * session's own run), `stopped` at now, outcome "its session ended", `--by auto-finish`, so a session that comes back and
 * reports on it (`state`, `finish`) replaces the end. At now, not at the run's last event: the sweep learned it now, and a
 * past end would drop a long-open card from the board's Done hour at once. An empty or absent scan closes nothing.
 * Second, the runs that have gone quiet: open and `running` or `fixing` (they owe beats), with no event for STALE_MS, each by a
 * `finish --state stopped --by sweep` so the ledger's last line for it closes. Never a run parked on a person (waiting, review
 * or plan: a weekend over a question is not a dead run while its session lives, and finishing it would refuse its own finish
 * when it resumes), a helper of any kind, a storyteller, a researcher, a parent session's own run (`--self`) or an editor (an
 * editor beats nothing while its authors work). Only authors and critics are closed (SWEPT_KINDS). A run with an entry in `lastWrite` (its transcript's last write, per `quietSign`) is instead ended QUIET_MS after its last sign of
 * life, `failed` by `auto-finish` (so its own later finish replaces it); one with none keeps the STALE_MS rule above.
 * Returns the runs it closed (or, with `dryRun`, would). Only the CLI calls it, on `agent start`, `agent sweep` and `card status`: a board read never writes.
 */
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

/**
 * The commit an author's branch holds above its start tip and main, for a run the sweep stops or fails (finish records one itself
 * only for a `done` author): the card keeps its work built, so an ack or a stop never sends it back to Backlog. Nothing for any
 * other kind.
 */
function keptCommit(agent: LedgerAgent): { result?: AgentResult } {
  const made = agent.kind === 'author' ? madeAboveBase(agent) : null;
  return made ? { result: made } : {};
}

/** How a quiet author ends (`endOfStopped`), with the commit its branch gained recorded on the run, whether it ended failed or done. */
function endedByQuiet(agent: LedgerAgent) {
  const kept = keptCommit(agent);
  const end = endOfStopped(agent, !!kept.result && finishedItsBeats(agent));
  return { ...end, ...kept };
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

/**
 * Ends the run of `sid:name` whose subagent has stopped without finishing it (the SubagentStop hook, `agent auto-finish`):
 * `finish --by auto-finish`: an author's or a critic's run (work that owes a commit or findings) is `failed`, outcome
 * "stopped without agent finish", so its card shows a failure and not a Done it never reported; any other kind (a helper,
 * researcher, storyteller) is `done`, outcome `auto-finished`. Only a run still `running` or `fixing`: never one parked on a
 * person (plan, waiting, review), one already over, a standing helper, an editor or a parent session's own run (`--self`),
 * which idle between requests by design. A later finish by the agent replaces this one (events.ts). Returns the run it ended, or null when it ended none.
 */
export function autoFinish(registry: RegistryCore, sid: string, name: string): LedgerAgent | null {
  const agent = registry.agents().find((one) => one.sid === sid && one.name === name);
  if (!agent?.run || !canAutoEnd(agent)) {
    return null;
  }
  try {
    return finish(registry, name, {
      sid,
      run: agent.run,
      ...endedByQuiet(agent),
      by: 'auto-finish',
    });
  } catch {
    // another writer ended it first: the run is over either way
    return null;
  }
}

/**
 * The SessionEnd hook's end (`agent end-session`): closes every run still open for the session `sid` (the first 8 of its
 * id), at once and not at the sweep's next look. Only a running or fixing run ends: one parked on a question, a plan check
 * or a story review waits for a person and stays open, as the sweep leaves it. Never an editor's run (an editor outlives its authors' sessions' end by design) or a
 * standing helper; a parent session's own run (`--self`) ends with its session as the sweep ends it. Each is finished
 * `stopped`, outcome "its session ended", `--by auto-finish`, so a resumed session's own later finish replaces it.
 * Returns the runs it closed.
 */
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
      ended.push(agent);
    } catch {
      // another writer closed it first: the run is over either way
    }
  }
  return ended;
}
