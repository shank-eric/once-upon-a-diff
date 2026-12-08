/**
 * Runs `once-upon compact` as a child process of this program (the bridge's daily job), so the synchronous git calls it makes under
 * the logs' locks never hold the bridge's event loop. Never rejects.
 */
import { execFile } from 'node:child_process';
import { exitCodeOf, type RunResult } from './os.ts';

/** A verb (`compact`, `backup --if-due`) through the same entry file and Node flags this process was started with, over a limit of ten minutes. */
export function spawnVerb(
  home: string,
  verb: string[],
  timeoutMs = 10 * 60 * 1000,
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [...process.execArgv, process.argv[1] ?? '', ...verb],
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

/** A compaction: `once-upon compact` as a child of this program. */
export const spawnCompact = (home: string, timeoutMs?: number): Promise<RunResult> =>
  spawnVerb(home, ['compact'], timeoutMs);

/** A backup that skips itself when the newest copy is fresh: `once-upon backup --if-due` as a child of this program. */
export const spawnBackup = (home: string, timeoutMs?: number): Promise<RunResult> =>
  spawnVerb(home, ['backup', '--if-due'], timeoutMs);
