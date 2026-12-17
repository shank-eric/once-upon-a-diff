/** A doc that quotes a number follows the test that pins it. */

/** A waiting listener is live while its last beat is this recent (and its process is alive). */
export const LISTENER_WAITING_MS = 15_000;

/** A listener handling a request is live for this long without a beat: the agent is working, not waiting. */
export const LISTENER_HANDLING_MS = 10 * 60_000;

/** How long without a history note is still one stretch of listening: a whole handover, which is live that long, and a beat. */
export const LISTENING_STRETCH_MS = LISTENER_HANDLING_MS + LISTENER_WAITING_MS;

/** A session quiet for this long loses its build and fix claims and its working mark. */
export const SESSION_QUIET_MS = 30 * 60_000;

/** No word from the session for this long, and its listener not handling the question: it looks abandoned. */
export const QUESTION_STALL_MS = 5 * 60_000;

/** A relayed question waits on the owner session and the agent resuming, so it stalls later. */
export const QUESTION_RELAY_STALL_MS = 15 * 60_000;

/* terms imports nothing, so this day is not retention.ts's DAY_MS: the bridge's retention-windows test pins the two together. */
/** An agent binding older than this is stale: the agent's session has long moved on. */
export const BINDING_FRESH_MS = 24 * 3600_000;

export const QUESTION_BACKLOG_MS = 24 * 3600_000;

/** Asked QUESTION_BACKLOG_MS ago or more. A missing or unparseable date counts as fresh. */
export function isQuestionExpired(askedAt: string | null | undefined, now = Date.now()): boolean {
  const asked = Date.parse(askedAt ?? '');
  return Number.isFinite(asked) && now - asked >= QUESTION_BACKLOG_MS;
}
