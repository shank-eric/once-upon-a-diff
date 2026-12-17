// Imports Preact from /assets/preact.mjs (the bridge serves it), so only a page loads this file.
import { useCallback, useLayoutEffect, useRef, useState } from '/assets/preact.mjs';
import { createPoll, type Poll, type PollView } from './poll.ts';

export function usePoll<T>(
  load: (signal: AbortSignal) => Promise<T>,
  options: { everyMs: number },
): PollView<T> & { refresh: () => Promise<void> } {
  const { everyMs } = options;
  const [view, setView] = useState<PollView<T>>({ data: null, error: null, failed: 0 });
  const latest = useRef(load);
  latest.current = load;
  const poll = useRef<Poll | null>(null);
  // a layout effect, so the first load starts with the first draw and not after the next paint
  useLayoutEffect(() => {
    const started = createPoll<T>({
      load: (signal) => latest.current(signal),
      everyMs,
      onChange: setView,
    });
    poll.current = started;
    started.start();
    return () => {
      started.stop();
      poll.current = null;
    };
  }, [everyMs]);
  const refresh = useCallback(() => poll.current?.refresh() ?? Promise.resolve(), []);
  return { ...view, refresh };
}
