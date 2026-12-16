import { spawn } from 'node:child_process';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir } from '../stores/fs/files.ts';
import { LOCK_RULES } from '../stores/fs/lock-rule.ts';
import { heavyLockPath, type HeavyLane } from './paths.ts';
import { take, type Waited } from './take.ts';

const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const;

/** `3:40 PM`, local time. */
function clock(now: Date): string {
  const hours = now.getHours();
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** A lock nobody has touched for this long was left by a crash (LOCK_RULES.heavy). The holder touches it every half of this while it runs. */
const DEFAULT_STALE_MS = LOCK_RULES.heavy.staleMs;

/** Options of `runHeavy` beyond the lock itself. */
export interface HeavyOptions {
  /** the environment the lock path, the poll and the stale time are read from, and the command runs in (default `process.env`) */
  env?: NodeJS.ProcessEnv;
  /** a deploy goes ahead of the runs that wait (never of the holder) */
  priority?: 'deploy';
  /** told once, when the run has the lock, how long it waited (0 and position 0 when it did not) */
  onWaited?: (waited: Waited) => void;
  /** where the run's own lines go instead of `say` */
  logFile?: string;
  lane?: HeavyLane;
}

/** The lock's path and timing, from the environment. */
function lockSettings(env: NodeJS.ProcessEnv, lane: HeavyLane | undefined) {
  const poll = Number(env.ONCE_UPON_HEAVY_POLL);
  const stale = Number(env.ONCE_UPON_HEAVY_STALE_MS);
  return {
    lock: heavyLockPath(env, lane),
    pollMs: (poll > 0 ? poll : 5) * 1000,
    staleMs: stale > 0 ? stale : DEFAULT_STALE_MS,
  };
}

/** Waits for the lock and tells how long it waited; the release. Never leaves `logFd` open on a failure. */
async function acquire(
  run: { name: string; command: string[]; options: HeavyOptions },
  tell: (line: string) => void,
  settings: ReturnType<typeof lockSettings>,
  logFd: number | undefined,
): Promise<() => Promise<void>> {
  const { options } = run;
  const laneNote = options.lane ? ` (${options.lane} lane)` : '';
  try {
    const taken = await take({
      ...settings,
      who: `${run.name} (${clock(new Date())}): ${run.command.join(' ')}`,
      waiting: (holder) => tell(`once-upon heavy${laneNote}: waiting for ${holder}`),
      lost: () =>
        tell('once-upon heavy: the lock was taken over while this run held it (it stalled)'),
      deploy: options.priority === 'deploy',
    });
    const { waitedMs, position, holder } = taken.waited;
    if (position > 0) {
      tell(
        `once-upon heavy${laneNote}: waited ${Math.round(waitedMs / 1000)} s (position ${position} on arrival, behind ${holder})`,
      );
    }
    try {
      options.onWaited?.(taken.waited);
    } catch {
      // a note about the wait must never fail or delay the command
    }
    return taken.release;
  } catch (err) {
    if (logFd !== undefined) {
      closeSync(logFd);
    }
    throw err;
  }
}

/** The command's environment: `ONCE_UPON_PATH` becomes its PATH, and the caller's umask is applied to this process. */
function childEnvOf(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const childEnv = { ...env };
  if (childEnv.ONCE_UPON_PATH) {
    childEnv.PATH = childEnv.ONCE_UPON_PATH;
  }
  delete childEnv.ONCE_UPON_PATH;
  const callerUmask = /^[0-7]{1,4}$/.test(childEnv.ONCE_UPON_CALLER_UMASK ?? '')
    ? parseInt(childEnv.ONCE_UPON_CALLER_UMASK as string, 8)
    : null;
  delete childEnv.ONCE_UPON_CALLER_UMASK;
  if (callerUmask !== null) {
    process.umask(callerUmask);
  }
  return childEnv;
}

/** Runs the command with the signals forwarded to it; its exit code. */
function spawnForwarding(
  command: string[],
  childEnv: NodeJS.ProcessEnv,
  logFd: number | undefined,
  tell: (line: string) => void,
): Promise<number> {
  let signalled = 0;
  const forward = (signal: keyof typeof SIGNALS, child: ReturnType<typeof spawn>) => () => {
    signalled ||= SIGNALS[signal];
    child.kill(signal);
  };
  return new Promise<number>((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      stdio: logFd === undefined ? 'inherit' : ['inherit', logFd, logFd],
      env: childEnv,
    });
    const handlers = (Object.keys(SIGNALS) as (keyof typeof SIGNALS)[]).map(
      (signal) => [signal, forward(signal, child)] as const,
    );
    for (const [signal, handler] of handlers) {
      process.on(signal, handler);
    }
    const done = (code: number) => {
      for (const [signal, handler] of handlers) {
        process.off(signal, handler);
      }
      resolve(code);
    };
    child.on('error', (err) => {
      tell(`once-upon heavy: can't run ${command[0]}: ${err.message}`);
      done(127);
    });
    child.on('close', (code, signal) => {
      const number = signal ? (os.constants.signals[signal] ?? signalled) : signalled;
      done(code ?? 128 + number);
    });
  });
}

/**
 * Runs `command` (a program and its arguments) once it holds the lock, and resolves to its exit code: the command's own,
 * 128 plus the signal's number when a signal ended it, 127 when it can't be started (the log, if any, says so too).
 */
export async function runHeavy(
  name: string,
  command: string[],
  say: (line: string) => void,
  options: HeavyOptions = {},
): Promise<number> {
  const { logFile, lane, env = process.env } = options;
  const settings = lockSettings(env, lane);
  let logFd: number | undefined;
  if (logFile) {
    ensureDir(path.dirname(logFile));
    logFd = openSync(logFile, 'a', 0o600);
  }
  const tell = (line: string) =>
    logFd === undefined ? say(line) : writeFileSync(logFd, line + '\n');
  const release = await acquire({ name, command, options }, tell, settings, logFd);
  try {
    return await spawnForwarding(command, childEnvOf(env), logFd, tell);
  } finally {
    await release();
    if (logFd !== undefined) {
      closeSync(logFd);
    }
  }
}
