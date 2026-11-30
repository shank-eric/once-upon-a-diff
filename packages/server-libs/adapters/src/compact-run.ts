/**
 * Runs `once-upon compact` as a child process of this program (the bridge's daily job), so the synchronous git calls it makes under
 * the logs' locks never hold the bridge's event loop. Never rejects.
 */
import { execFile } from 'node:child_process';
import { exitCodeOf, type RunResult } from './os.ts';

/** A compaction through the same entry file and Node flags this process was started with, over a limit of ten minutes. */
export function spawnCompact(home: string, timeoutMs = 10 * 60 * 1000): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [...process.execArgv, process.argv[1] ?? '', 'compact'],
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, ONCE_UPON_HOME: home },
      },
      (err, stdout, stderr) => {
        const failed = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        const code = failed ? exitCodeOf(failed) : 0;
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: !!failed?.killed,
        });
      },
    );
  });
}
