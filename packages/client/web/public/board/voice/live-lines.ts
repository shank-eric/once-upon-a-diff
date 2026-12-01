/*
 * The voice panel's own short poll of the session's lines, so a line shows when Larmor queues it and changes in place as it
 * plays, without waiting for the board's 3 s poll and its build (the phone page does the same over a socket; the bridge has
 * none, so this asks every second while the panel is shown and voice is not over). The board's lines stay the fallback.
 */
import { useEffect, useState } from '/assets/preact.mjs';
import { createPoll } from '/assets/bridge-client/poll.ts';
import type { BoardVoiceLine } from '/assets/types.ts';

export const LINES_POLL_MS = 1000;

/** The label for a spoken line's status, as the phone page used to word them; a spoken line has none. */
const STATUS_LABEL: Record<NonNullable<BoardVoiceLine['status']>, string> = {
  queued: 'Speaking…',
  spoken: '',
  cut_off: '(cut off)',
  not_spoken_paused: '(not spoken)',
  not_spoken_loading: '(not spoken)',
  not_spoken_failed: '(not spoken)',
  not_spoken_away: '(not spoken)',
};

export const statusLabel = (line: BoardVoiceLine): string =>
  line.status ? STATUS_LABEL[line.status] : '';

/** The lines the 1 s poll last saw for `session`, or null (none yet, or not polling): the caller then shows the board's. */
export function useLiveLines(
  session: string | null,
  fetchLines: ((session: string, signal: AbortSignal) => Promise<BoardVoiceLine[]>) | undefined,
): BoardVoiceLine[] | null {
  const [seen, setSeen] = useState<{ session: string; lines: BoardVoiceLine[] } | null>(null);
  useEffect(() => {
    if (!session || !fetchLines) {
      return undefined;
    }
    const poll = createPoll<BoardVoiceLine[]>({
      load: (signal) => fetchLines(session, signal),
      everyMs: LINES_POLL_MS,
      onChange: (view) => {
        if (view.data) {
          setSeen({ session, lines: view.data });
        }
      },
    });
    poll.start();
    return () => {
      poll.stop();
      setSeen(null); // shown again later, the board's lines are fresher than these until the poll answers
    };
  }, [session, fetchLines]);
  return session && seen?.session === session ? seen.lines : null;
}
