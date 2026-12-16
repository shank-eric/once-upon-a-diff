import { plural } from '@once-upon-a-diff/terms/text';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import {
  processRunning,
  ownProcess,
  sessionStatus,
} from '@once-upon-a-diff/adapters/claude-sessions/registry-process';

/** How long the session that started a wait may sit idle before the wait stops: the prompt-cache window. */
export const SESSION_IDLE_MS = 60 * 60000;

/** The window in words: minutes, or seconds for one under a minute (tests use short ones). */
export const windowText = (windowMs: number) => {
  if (windowMs === SESSION_IDLE_MS) {
    return 'an hour';
  }
  return windowMs >= 60000
    ? plural(Math.round(windowMs / 60000), 'minute')
    : plural(Math.round(windowMs / 1000), 'second');
};

/** Why a wait stops once the Claude process that started it is gone. */
export const SESSION_ENDED = 'its Claude session ended';

/** A registry status that is the session waiting for its next prompt: "shell" is idle with a background shell (the wait itself) running. */
const isIdleStatus = (status: string) => status === 'idle' || status === 'shell';

/**
 * Why this wait's Claude session is over (and its id), or null; null too when there is nothing to watch. The session's process is found once, now: the first ancestor of
 * `fromPid` with a registry entry (a registry session id can name several processes, and Claude Code rewrites it on
 * /clear and /resume). From then on only that pid is asked, never through sessionLive's cache. Gone, or idle (status "idle"
 * or "shell" for idleMs by statusUpdatedAt), holds over two looks in a row, so one bad read can't end a live wait. No
 * session, no registry ancestor, a torn read or another status ("busy", "waiting"): never a reason.
 */
export function sessionWatch(
  home: string,
  session: string | null | undefined,
  { idleMs = SESSION_IDLE_MS, fromPid = process.ppid }: { idleMs?: number; fromPid?: number } = {},
): (() => { reason: string; session: string } | null) | null {
  const dir = readSettings(home).board.sessionsDir;
  const proc = session ? ownProcess(dir, fromPid) : null;
  if (!session || !proc) {
    return null;
  }
  let last: string | null = null;
  const look = (): string | null => {
    if (!processRunning(proc, last === SESSION_ENDED)) {
      return SESSION_ENDED;
    }
    const entry = sessionStatus(dir, proc);
    const idle =
      entry && isIdleStatus(entry.status) && Date.now() - entry.statusUpdatedAt >= idleMs;
    return idle ? `its Claude session was idle for ${windowText(idleMs)}` : null;
  };
  return () => {
    const now = look();
    const reason = now !== null && now === last ? now : null;
    last = now;
    return reason === null ? null : { reason, session };
  };
}
