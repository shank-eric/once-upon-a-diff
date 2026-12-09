/**
 * How long an agent run, a helper or a queued request counts as live (milliseconds), with the one test that reads them:
 * the run's side of the windows (liveness.ts has the story listener's side; foundation's github-windows.ts the GitHub
 * answers'). `once-upon doctor` prints all three from `ALL_WINDOWS` (windows.ts). A run's end is an event first (agent
 * finish, the SubagentStop hook, the SessionEnd hook, a story's publish, a merged PR); these windows only cover a run no
 * event ever closed.
 *
 * Left out on purpose, not "is it alive" decisions: caches and debounces (GitHub's are in github-windows.ts), retention
 * (`KEEP_MS`, `board_done_hours`: how long records are kept), and lock timeouts.
 */

/* terms imports nothing, so this day is not retention.ts's DAY_MS: the bridge's retention-windows test pins the two together. */
/** A run with no event this long is taken to be dead: it holds no build slot, and an unnamed beat does not land on it. */
export const STALE_MS = 24 * 3600 * 1000;

/**
 * A work run (running or fixing) whose own subagent transcript, and every event of its own, has been silent this long is dead
 * (board/stages/dead-runs.ts). Only a run whose transcript is found is judged by it: with none, STALE_MS stands.
 */
export const QUIET_MS = 30 * 60 * 1000;

/** The subagent PostToolUse hook (extras/hooks/auto-beat.sh) writes one progress line per agent per this long, however many tools it runs. */
export const AUTO_BEAT_MS = 20 * 1000;

/** A storyteller with no event this long is dead (the sweep never closes it): it is not working and holds no gate. */
export const STORYTELLER_STALE_MS = 3600 * 1000;

/** A helper's row leaves the Helpers row this long after its last sign of life (a row filter, not a run's end). */
export const HELPER_IDLE_MS = 8 * 3600 * 1000;

/** A PR is "new" (shown as learned news) for this long after it opened. */
export const NEW_PR_MS = 24 * 3600 * 1000;

/** A queued Start-listening request lives this long before it expires. */
export const PENDING_LISTEN_MS = 15 * 60 * 1000;

/** Whether the last sign of life is further back than the window: the one "gone quiet" test (the window itself is still live). */
export const isSilentPast = (lastSignMs: number, nowMs: number, windowMs: number): boolean =>
  nowMs - lastSignMs > windowMs;
