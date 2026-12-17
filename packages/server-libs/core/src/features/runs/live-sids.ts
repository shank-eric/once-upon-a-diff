/** Gone = session id not live and its Claude process not running (a terminal keeps it across `/clear`); none if the scan can't be trusted. */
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
