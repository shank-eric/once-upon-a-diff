/*
 * The browser and the dev server behind `once-upon story shoot`: the only place that starts a repo's app (its recipe's `start`
 * command, in the repo, a process group of its own that is killed when the run ends) and loads Playwright (imported only when a
 * shot is wanted, so nothing else pays for it). A shot is a PNG file in a folder this adapter owns and removes on `close`, plus the
 * response status and alert text, so the caller can refuse a page that shows an error. It never intercepts or fakes a request.
 */
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What a repo's `screens` setting tells (foundation/settings.ts RepoSettings.screens). */
export interface ShooterRecipe {
  /** the command that serves the app, run in the repo */
  start: string;
  /** a URL that answers once the app is up; shot urls without a host are read against it */
  ready?: string;
  /** a command run once before `start` (seed data, a build) */
  setup?: string;
  /** a KEY=value file whose lines go into the app's environment */
  env_file?: string;
}

export interface ShotRequest {
  url: string;
  viewport: { width: number; height: number };
  /** the whole page, no taller than `maxHeight`; else the viewport's crop */
  fullPage: boolean;
  maxHeight: number;
}

export interface ShotResult {
  /** the PNG, in a file the shooter removes on close */
  file: string;
  /** the HTTP status of the page's response (0 when there was none) */
  status: number;
  /** the text of the page's alert elements (role=alert, [data-error]); empty when it shows none */
  alerts: string;
}

export interface Shooter {
  shoot(request: ShotRequest): Promise<ShotResult>;
  /** stops the browser and the app and removes the shots' folder; safe to call twice */
  close(): Promise<void>;
}

/** Starts the app and a browser for `recipe` in `repo`; throws, saying why, when it cannot (no chromium, the app never answers). */
export type LaunchShooter = (recipe: ShooterRecipe, repo: string) => Promise<Shooter>;

const READY_MS = 60_000;
const HARD_CAP_MS = 5 * 60_000;
const POLL_MS = 500;
const KILL_WAIT_MS = 1000;

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

/** The KEY=value lines of an env file (blank lines and # comments skipped). */
function envOf(file: string | undefined): Record<string, string> {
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

/** Signals the server's whole process group. */
function killGroup(server: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    if (server.pid) {
      process.kill(-server.pid, signal);
    }
  } catch {
    // already gone
  }
}

/** Stops the group: SIGTERM, then SIGKILL after a short wait for a wrapper that ignores it. */
async function stopGroup(server: ChildProcess): Promise<void> {
  killGroup(server);
  await sleep(KILL_WAIT_MS);
  killGroup(server, 'SIGKILL');
}

export const launchShooter: LaunchShooter = async (recipe, repo) => {
  if (recipe.ready && (await answers(recipe.ready))) {
    throw new Error(
      `something already answers at ${recipe.ready}: it may be an older run's app, so nothing was shot; stop it and shoot again`,
    );
  }
  const env = { ...process.env, ...envOf(recipe.env_file) };
  if (recipe.setup) {
    execSync(recipe.setup, { cwd: repo, env, stdio: 'ignore', timeout: HARD_CAP_MS });
  }
  const server = spawn(recipe.start, {
    cwd: repo,
    env,
    shell: true,
    detached: true,
    stdio: 'ignore',
  });
  server.unref();
  const killOnExit = () => killGroup(server, 'SIGKILL');
  process.once('exit', killOnExit);
  const onSignal = () => {
    killOnExit();
    process.exit(1);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const folder = mkdtempSync(path.join(os.tmpdir(), 'once-upon-shots-'));
  let browser: { close(): Promise<void> } | undefined;
  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(cap);
    await browser?.close().catch(() => undefined);
    process.off('exit', killOnExit);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await stopGroup(server);
    rmSync(folder, { recursive: true, force: true });
  };
  const cap = setTimeout(() => void close(), HARD_CAP_MS);
  cap.unref();
  try {
    if (recipe.ready) {
      await waitReady(recipe.ready, server);
    }
    const { chromium } = await import('playwright-core');
    const launched = await chromium.launch();
    browser = launched;
    let count = 0;
    return {
      close,
      async shoot(request) {
        const page = await launched.newPage({ viewport: request.viewport });
        try {
          const url = new URL(request.url, recipe.ready).href;
          const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
          const file = path.join(folder, `${(count += 1)}.png`);
          const { width } = request.viewport;
          const tall = request.fullPage
            ? Number(await page.evaluate('document.documentElement.scrollHeight'))
            : 0;
          await page.screenshot({
            path: file,
            ...(tall > request.viewport.height
              ? {
                  fullPage: true,
                  clip: { x: 0, y: 0, width, height: Math.min(tall, request.maxHeight) },
                }
              : {}),
          });
          const alerts = String(
            await page.evaluate(
              "Array.from(document.querySelectorAll('[role=alert], [data-error]')).map((el) => el.innerText).join('\\n')",
            ),
          );
          return { file, status: response?.status() ?? 0, alerts };
        } finally {
          await page.close();
        }
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
};
