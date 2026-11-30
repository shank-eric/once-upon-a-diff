import { spawnCompact } from '@once-upon-a-diff/adapters/compact-run';
import type { RunResult } from '@once-upon-a-diff/adapters/os';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';

/** The first compaction runs this long after the bridge starts, then every day. */
export const FIRST_COMPACTION_MS = 5 * 60 * 1000;

/**
 * Runs `once-upon compact` from the bridge: once a few minutes after it starts, then every 24 hours, as a child process (its
 * synchronous git calls under the logs' locks must not hold the bridge's event loop). The child takes the same lock `doctor --fix`
 * does. A failed child is logged once and never reaches the bridge. The timer is unref'd. Returns a function that stops it.
 */
export function startDailyCompaction(
  home: string,
  log: (line: string) => void,
  { spawn = spawnCompact }: { spawn?: (home: string) => Promise<RunResult> } = {},
): () => void {
  const run = async () => {
    const done = await spawn(home);
    if (done.code !== 0) {
      const why = done.timedOut ? 'timed out' : (done.stderr || done.stdout).trim();
      log(`daily log compaction failed (exit ${done.code}): ${why}`);
      return;
    }
    const said = done.stdout.trim();
    if (said && !said.startsWith('nothing in')) {
      log(`compacted logs: ${said.replaceAll('\n', '; ')}`);
    }
  };
  let timer: NodeJS.Timeout = setTimeout(() => {
    void run();
    timer = setInterval(() => void run(), DAY_MS);
    timer.unref();
  }, FIRST_COMPACTION_MS);
  timer.unref();
  // clearTimeout and clearInterval are one call in Node
  return () => clearTimeout(timer);
}
