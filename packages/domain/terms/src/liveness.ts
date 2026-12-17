/**
 * How long a story-handling signal counts as live (milliseconds): the one table of those windows. State and core import
 * these; a doc that quotes a number follows the test that pins it (test/liveness.test.ts).
 *
 * Left out on purpose, other concepts:
 * - agent-run liveness in state's agents/events.ts (`STALE_MS` 24 h, `QUIET_MS` 30 min, `STORYTELLER_STALE_MS` 1 h):
 *   the registry's own rules for a run, not for a story's listener, claim or question. Equal numbers here are coincidence.
 * - `PENDING_LISTEN_MS` (a queued request's TTL), `listen_idle_minutes` (a config default), `HELPER_IDLE_MS` (a board
 *   row filter) and the retention windows (how long records are kept).
 *
 * A fix request's claim has no window: it stands until the fix is reported on or taken back, because nothing refreshes it
 * the way `once-upon builds --start` refreshes a build claim (fixes/index.ts says why).
 */

/** A waiting listener is live while its last beat is this recent (and its process is alive). */
export const LISTENER_WAITING_MS = 15_000;

/** A listener handling a request is live for this long without a beat: the agent is working, not waiting. */
export const LISTENER_HANDLING_MS = 10 * 60_000;

/** How long without a history note is still one stretch of listening: a whole handover, which is live that long, and a beat. */
export const LISTENING_STRETCH_MS = LISTENER_HANDLING_MS + LISTENER_WAITING_MS;

/**
 * A session that said nothing for this long no longer holds its build claim or its working mark. One window for both.
 * (A mark is also dropped once its listener is gone: that is a rule on top of this window, in state's working.ts.)
 */
export const SESSION_QUIET_MS = 30 * 60_000;

/** No word from the session for this long, and its listener not handling the question: it looks abandoned. */
export const QUESTION_STALL_MS = 5 * 60_000;

/**
 * A relayed question the agent hasn't said a word about yet has to wait for the owner session to send it (it may be
 * in the middle of a turn) and for the agent to resume, so it gets longer before it counts as gone quiet.
 */
export const QUESTION_RELAY_STALL_MS = 15 * 60_000;

/* terms imports nothing, so this day is not retention.ts's DAY_MS: the bridge's retention-windows test pins the two together. */
/** An agent binding older than this is stale: the agent's session has long moved on. */
export const BINDING_FRESH_MS = 24 * 3600_000;

/**
 * A question a first wait still hands over: asked within this long ago (the panel tells the reader it will wait).
 * An older one is expired: the panel shows it so and no wait hands it over (`isQuestionExpired`).
 */
export const QUESTION_BACKLOG_MS = 24 * 3600_000;

/** Asked QUESTION_BACKLOG_MS ago or more. A missing or unparseable date counts as fresh. */
export function isQuestionExpired(askedAt: string | null | undefined, now = Date.now()): boolean {
  const asked = Date.parse(askedAt ?? '');
  return Number.isFinite(asked) && now - asked >= QUESTION_BACKLOG_MS;
}
