/**
 * What the CLI may call live when it decides a run has lost its session (`agent sweep`, `agent start`, `card status`): the first
 * 8 of each live session's id from Claude Code's registry, and the pids of the running Claude processes. A run is gone only when
 * its session id is not live and the Claude process that started it is not running (a terminal keeps its process across `/clear`
 * while its session id changes; the programs the process started prove nothing). None of either when the scan cannot be trusted
 * (the registry folder is missing or unreadable, a file that could not be used has a running pid so its session is unknown, not
 * gone, or `ps` gave no answer). The registry half is the board's test (board/src/stages/sessions.ts); an empty list closes
 * nothing (state's registry `sweep`).
 */
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { liveRegistry } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import {
  liveClaudePids,
  owningClaudePid,
} from '@once-upon-a-diff/adapters/claude-sessions/claude-processes';

export interface Liveness {
  liveSids: string[];
  claudePids: ReadonlySet<number> | null;
}

const UNKNOWN: Liveness = { liveSids: [], claudePids: null };

export async function trustedLiveness(home: string): Promise<Liveness> {
  const { sessions, health, unknown } = await liveRegistry(readSettings(home).board.sessionsDir);
  if (health.folder !== 'ok' || unknown || !sessions.length) {
    return UNKNOWN;
  }
  const claudePids = await liveClaudePids();
  return claudePids
    ? { liveSids: sessions.map((one) => one.session.slice(0, 8)), claudePids }
    : UNKNOWN;
}

/** The Claude process this call runs under, for a beat to record (a run resumed under a new process follows it); null outside a Claude session. */
export const beatingClaudePid = (session: string | null): Promise<number | null> =>
  session ? owningClaudePid() : Promise.resolve(null);
