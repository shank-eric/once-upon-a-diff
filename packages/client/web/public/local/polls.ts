// The version check runs only while the panel is closed: the open panel's own tick looks then.
import { createPoll } from '/assets/bridge-client/poll.ts';
import { STILL_OPEN_MS } from '/assets/terms/timing.ts';

const POLL_MS = 5000;

/** Starts both. `closed` says whether the panel is closed, `reload` looks for a new version, `seen` tells the bridge the page is open. Returns the stop. */
export function startLocalPolls({
  closed,
  reload,
  seen,
}: {
  closed: () => boolean;
  reload: (signal: AbortSignal) => Promise<void> | void;
  seen: (signal: AbortSignal) => Promise<unknown>;
}) {
  const whileClosed = createPoll<void>({
    everyMs: POLL_MS,
    load: async (signal) => {
      if (closed()) {
        await reload(signal);
      }
    },
    onChange: () => {},
  });
  const stillOpen = createPoll<void>({
    everyMs: STILL_OPEN_MS,
    whenHidden: true,
    load: async (signal) => void (await seen(signal)),
    onChange: () => {},
  });
  whileClosed.start();
  stillOpen.start();
  return () => {
    whileClosed.stop();
    stillOpen.stop();
  };
}
