import { useEffect, useRef, useState } from '/assets/preact.mjs';
import { createPoll } from '/assets/bridge-client/poll.ts';
import { usePoll } from '/assets/bridge-client/use-poll.ts';
import {
  isOldBoard,
  newPollLog,
  pollEnded,
  pollStarted,
  type PollLog,
} from '/assets/board/header/timing-text.ts';
import type { BoardData } from '/assets/types.ts';

const POLL_MS = 3000;
/** A hidden tab's slow poll: the board it shows on return is at most this old, and the focus load then brings it current. */
const HIDDEN_POLL_MS = 30000;

/** A board older than a few seconds when the tab is looked at again is shown as stale until the fetch that return starts lands. */
function useStaleOnReturn(polled: { current: PollLog }) {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const onReturn = () => setStale((was) => was || isOldBoard(polled.current, Date.now()));
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        polled.current.hiddenSince = true;
      } else {
        onReturn();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
    };
  }, []);
  return [stale, setStale] as const;
}

export function useBoardPoll(load: (signal: AbortSignal) => Promise<BoardData>) {
  // what this page measured of its polls (the tooltip on the summary): read at each redraw, which every poll causes
  const polled = useRef<PollLog>(newPollLog());
  const [stale, setStale] = useStaleOnReturn(polled);
  const view = usePoll(
    async (signal) => {
      const start = Date.now();
      pollStarted(polled.current, start);
      const answer = await load(signal);
      pollEnded(polled.current, start, Date.now());
      setStale(false);
      return answer;
    },
    { everyMs: POLL_MS },
  );
  const { refresh } = view;
  // the visible poll skips a hidden tab, so this one keeps the board from going stale there
  useEffect(() => {
    const hidden = createPoll<void>({
      everyMs: HIDDEN_POLL_MS,
      whenHidden: true,
      load: () => refresh(),
      onChange: () => {},
    });
    hidden.start();
    return () => hidden.stop();
  }, [refresh]);
  return { view, polled, stale };
}
