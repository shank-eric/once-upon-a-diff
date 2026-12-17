import { spawnBackup } from '@once-upon-a-diff/adapters/compact-run';
import type { RunResult } from '@once-upon-a-diff/adapters/os';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';

/** The first backup runs this long after the bridge starts (after the compaction's five minutes), then every day. */
export const FIRST_BACKUP_MS = 8 * 60 * 1000;

/** A child process because the copy reads and writes files synchronously; a failed child is logged and never reaches the bridge. */
export function startDailyBackup(
  home: string,
  log: (line: string) => void,
  { spawn = spawnBackup }: { spawn?: (home: string) => Promise<RunResult> } = {},
): () => void {
  const run = async () => {
    const done = await spawn(home);
    if (done.code !== 0) {
      const why = done.timedOut ? 'timed out' : (done.stderr || done.stdout).trim();
      log(`daily backup failed (exit ${done.code}): ${why}`);
      return;
    }
    const said = done.stdout.trim();
    if (said.startsWith('backed up')) {
      log(said.replaceAll('\n', '; '));
    }
  };
  let timer: NodeJS.Timeout = setTimeout(() => {
    void run();
    timer = setInterval(() => void run(), DAY_MS);
    timer.unref();
  }, FIRST_BACKUP_MS);
  timer.unref();
  return () => clearTimeout(timer);
}
