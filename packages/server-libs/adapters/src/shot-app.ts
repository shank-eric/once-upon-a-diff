/*
 * The processes behind `once-upon story shoot`: the repo's app (its recipe's `start` command, in the repo) and any command a shot
 * engine runs. Each is spawned in a process group of its own and killed when the run ends, or when this process exits or is
 * signalled. Nothing here loads a browser.
 */
import { spawn, execSync, type ChildProcess, type StdioOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** What of a repo's `screens` setting serves its app. */
export interface AppRecipe {
  /** the command that serves the app, run in the repo; unset when the engine's own command reaches an app that is already up */
  start?: string;
  /** a URL that answers once the app is up; shot urls without a host are read against it */
  ready?: string;
  /** a command run once before `start` (seed data, a build) */
  setup?: string;
  /** a KEY=value file whose lines go into the app's environment */
  env_file?: string;
}

/** How long `setup` may run. */
export const SETUP_CAP_MS = 5 * 60_000;
const READY_MS = 60_000;
const POLL_MS = 500;
const KILL_WAIT_MS = 1000;
const POLL_STOP_MS = 50;

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

/** The KEY=value lines of an env file (blank lines and # comments skipped). */
export function envOf(file: string | undefined): Record<string, string> {
  if (!file) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) {
      out[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).status < 500;
  } catch {
    return false;
  }
}

async function waitReady(url: string, server: ChildProcess): Promise<void> {
  const until = Date.now() + READY_MS;
  while (Date.now() < until) {
    if (server.exitCode !== null) {
      throw new Error(
        `the screens recipe's start command exited (${server.exitCode}) before the app answered`,
      );
    }
    if (await answers(url)) {
      return;
    }
    await sleep(POLL_MS);
  }
  throw new Error(`the app did not answer at ${url} within ${READY_MS / 1000} s`);
}

/** Signals a child's whole process group. */
function killGroup(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    if (child.pid) {
      process.kill(-child.pid, signal);
    }
  } catch {
    // already gone
  }
}

/** Whether anything of the child's process group is still running. */
function groupAlive(child: ChildProcess): boolean {
  if (!child.pid) {
    return false;
  }
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A shell command in a process group of its own. */
export interface Group {
  child: ChildProcess;
  /** SIGTERM, then SIGKILL after a short wait for a group that ignores it; safe to call twice */
  stop(): Promise<void>;
}

/** Runs `command` in a group that dies with this process (exit, SIGINT, SIGTERM) and when `stop` is called. */
export function spawnGroup(
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: StdioOptions },
): Group {
  const child = spawn(command, { ...options, shell: true, detached: true });
  child.unref();
  const killOnExit = () => killGroup(child, 'SIGKILL');
  const onSignal = () => {
    killOnExit();
    process.exit(1);
  };
  process.once('exit', killOnExit);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      process.off('exit', killOnExit);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      killGroup(child);
      const until = Date.now() + KILL_WAIT_MS;
      while (Date.now() < until && groupAlive(child)) {
        await sleep(POLL_STOP_MS);
      }
      killGroup(child, 'SIGKILL');
    })());
  return { child, stop };
}

/**
 * Brings the repo's app up for a shot: refuses when something already answers at `ready` (an older run's app) and `start` is set,
 * runs `setup`, starts `start`, and waits for `ready` to answer. With no `start` the app is somebody else's and only `setup` runs.
 * Throws, saying why, with nothing left running. `close` stops the app.
 */
export async function serveApp(
  recipe: AppRecipe,
  repo: string,
): Promise<{ close(): Promise<void> }> {
  if (recipe.start && recipe.ready && (await answers(recipe.ready))) {
    throw new Error(
      `something already answers at ${recipe.ready}: it may be an older run's app, so nothing was shot; stop it and shoot again`,
    );
  }
  const env = { ...process.env, ...envOf(recipe.env_file) };
  if (recipe.setup) {
    execSync(recipe.setup, { cwd: repo, env, stdio: 'ignore', timeout: SETUP_CAP_MS });
  }
  if (!recipe.start) {
    return { close: async () => undefined };
  }
  const server = spawnGroup(recipe.start, { cwd: repo, env, stdio: 'ignore' });
  try {
    if (recipe.ready) {
      await waitReady(recipe.ready, server.child);
    }
  } catch (err) {
    await server.stop();
    throw err;
  }
  return { close: server.stop };
}
