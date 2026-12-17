import { afterEach, beforeEach } from 'node:test';
// node's own timers and clock: a test file may replace the global ones (the board page's test does, the panel's freezes Date)
import { setInterval } from 'node:timers';
import { performance } from 'node:perf_hooks';

/** How long no test may have run before a live handle counts as left running. As long as the test scripts' `--test-timeout`, so a slow teardown is not taken for a leak. */
const IDLE_MS = 60_000;

/** The kinds of handle that keep a process up and that a test can leave behind (the stdio pipes are always there, and not on this list). */
const LEAKS = new Set([
  'Timeout',
  'TCPServerWrap',
  'TCPSocketWrap',
  'UDPWrap',
  'ProcessWrap',
  'FSEventWrap',
]);

/** What is live that would keep the process up, by kind: `1 Timeout, 2 TCPSocketWrap`. */
function liveHandles(): string {
  const counts = new Map<string, number>();
  for (const name of process.getActiveResourcesInfo()) {
    if (LEAKS.has(name)) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts].map(([name, count]) => `${count} ${name}`).join(', ');
}

let guarded = false;

export function assertNoLiveTimers(): void {
  if (guarded) {
    return;
  }
  guarded = true;
  let running = 0;
  let idleSince: number | null = null;
  // not `after`: with a top-level `await test`, the root's `after` runs after the first test
  beforeEach(() => {
    running++;
  });
  afterEach(() => {
    running--;
    idleSince = performance.now();
  });
  setInterval(() => {
    if (running > 0 || idleSince === null || performance.now() - idleSince < IDLE_MS) {
      return;
    }
    // the watch's own interval is unref'd, so it is not listed
    const live = liveHandles();
    if (live) {
      process.stderr.write(
        `\nStill live ${IDLE_MS / 1000} s after the last test ended, so the process would not exit: ${live}. Tear down what started them in this file (stop the poll, unmount the app, flush the usage counter, clear the interval, close the server, kill the child).\n`,
      );
      process.exit(1);
    }
  }, 500).unref();
}
