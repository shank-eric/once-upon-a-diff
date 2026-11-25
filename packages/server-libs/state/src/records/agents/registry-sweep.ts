/** Closing the runs that have gone quiet: the sweep, the hook's auto-finish and a session's end. */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { isSweptRunState } from '@once-upon-a-diff/terms/run-states';
import { lastActivity } from './ledger.ts';
import { canAutoEnd, endOfStopped, quietSign } from './auto-end.ts';
import { livenessKey } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { STALE_MS, QUIET_MS, runIsOpen } from './events.ts';
import type { LedgerAgent } from './ledger.ts';
import { finish } from './registry-finish.ts';
import type { RegistryCore } from './registry-types.ts';

/**
 * The kinds a sweep closes: work and check runs (an author's, a critic's), which beat. A helper of any kind is never swept: it
 * idles between requests, and the live editor skill still registers the editor as one. A storyteller is not swept either: the board
 * drops its gate when it has been silent for STALE_MS (board/stages/agents.ts).
 */
const SWEPT_KINDS: (LedgerAgent['kind'] & string)[] = ['author', 'critic'];

/**
 * Whether a sweep leaves a run alone. A parent session's own run beats no one while it works, so it is never quiet: it ends when
 * its session is gone. Any other run is left while it is parked, not an author or critic, standing, or heard from lately.
 */
function sweepSpares(
  agent: LedgerAgent,
  now: Date,
  liveSids: readonly string[] | undefined,
  transcript: number | null,
): boolean {
  if (isSelfName(agent.name)) {
    return !(runIsOpen(agent) && !!liveSids?.length && !liveSids.includes(agent.sid));
  }
  if (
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
 * Closes the runs that have gone quiet: open and `running` or `fixing` (they owe beats), with no event for STALE_MS, each by a
 * `finish --state stopped --by sweep` so the ledger's last line for it closes. Never a run parked on a person (waiting, review
 * or plan: a weekend over a question is not a dead run, and finishing it would refuse its own finish when it resumes), a
 * helper of any kind, a storyteller, a researcher, a parent session's own run (`--self`) or an editor (an editor beats nothing while its authors work). Only authors and critics are
 * closed (SWEPT_KINDS). A parent session's own run is the one exception to the quiet rule: it is closed `stopped` (outcome "its
 * session ended") when `liveSids` (the first 8 of each live Claude session's id) is given, is not empty and lacks its session. An
 * empty or absent list closes nothing: it is a scan that found nothing or could not be trusted, not proof every session left.
 * A run with an entry in `lastWrite` (its transcript's last write, per `quietSign`) is instead ended QUIET_MS after its last sign of
 * life, `failed` by `auto-finish` (so its own later finish replaces it); one with none keeps the STALE_MS rule above.
 * Returns the runs it closed (or, with `dryRun`, would). Only the CLI calls it, on `agent start`, `agent sweep` and `card status`: a board read never writes.
 */
export function sweep(
  registry: RegistryCore,
  options: {
    at?: Date;
    dryRun?: boolean;
    liveSids?: readonly string[];
    /** The adapter's last transcript write per run (ms, keyed `sid:name`): an author or critic with an entry is judged by QUIET_MS, one without by STALE_MS. */
    lastWrite?: ReadonlyMap<string, number>;
  } = {},
): LedgerAgent[] {
  const now = options.at ?? new Date();
  const swept: LedgerAgent[] = [];
  for (const agent of registry.agents()) {
    const judged =
      !isSelfName(agent.name) && SWEPT_KINDS.includes(agent.kind as never) && !agent.standing;
    const transcript = judged ? quietSign(agent, options.lastWrite?.get(livenessKey(agent))) : null;
    if (sweepSpares(agent, now, options.liveSids, transcript)) {
      continue;
    }
    if (!options.dryRun && !sweepEnd(registry, agent, transcript, now)) {
      continue;
    }
    swept.push(agent);
  }
  return swept;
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
            outcome: isSelfName(agent.name) ? 'its session ended' : 'no sign of life for 24 hours',
            by: 'sweep',
            at: now,
          }
        : {
            ...endOfStopped(agent),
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
  const end = endOfStopped(agent);
  try {
    return finish(registry, name, {
      sid,
      run: agent.run,
      state: end.state,
      outcome: end.outcome,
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
      });
      ended.push(agent);
    } catch {
      // another writer closed it first: the run is over either way
    }
  }
  return ended;
}
