import { spawnCompact } from '@once-upon-a-diff/adapters/compact-run';
import type { RunResult } from '@once-upon-a-diff/adapters/os';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';

/** The first compaction runs this long after the bridge starts, then every day. */
export const FIRST_COMPACTION_MS = 5 * 60 * 1000;

/** A child process so its synchronous git calls under the logs' locks don't hold the bridge's event loop; same lock as `doctor --fix`. */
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
