/*
 * The engines behind `once-upon story shoot`: the only place that starts a repo's app (shot-app.ts) and a browser or a repo's own
 * browser-test command (the recipe's `engine`). `playwright`, the default, shoots each screen itself (shot-playwright.ts);
 * `cypress` runs the repo's own spec once for all screens and takes the PNGs it leaves (shot-command.ts). A shot is a PNG file in a
 * folder the engine owns and removes on `close`, plus the response status and alert text.
 */
import { serveApp, type AppRecipe } from './shot-app.ts';
import { commandShooter, commandTimeoutMs } from './shot-command.ts';
import { playwrightShooter } from './shot-playwright.ts';
import type { Shooter } from './shot-types.ts';

export type { ShotRequest, ShotResult, Shooter } from './shot-types.ts';

/** What a repo's `screens` setting tells (foundation/settings.ts RepoSettings.screens). */
export interface ShooterRecipe extends AppRecipe {
  /** `playwright` (unset) shoots each screen; `cypress` runs `command` once and takes the PNGs it leaves */
  engine?: 'playwright' | 'cypress';
  /** the `cypress` engine's command, run in the repo */
  command?: string;
  /** seconds the `cypress` command may run */
  timeout?: number;
}

/** Where `launch` puts what it logs (the command engine's output); unset: in its own scratch folder. */
export interface LaunchOptions {
  logFile?: string;
}

/** Starts the app and an engine for `recipe` in `repo`; throws, saying why, when it cannot (no chromium, the app never answers). */
export type LaunchShooter = (
  recipe: ShooterRecipe,
  repo: string,
  options?: LaunchOptions,
) => Promise<Shooter>;

const HARD_CAP_MS = 5 * 60_000;

export const launchShooter: LaunchShooter = async (recipe, repo, options = {}) => {
  const app = await serveApp(recipe, repo);
  const cypress = recipe.engine === 'cypress';
  // the cap is the command's own limit on top, so it never removes shots from under a run that is still inside its limit
  const timeoutMs = commandTimeoutMs(recipe.timeout);
  let engine: Shooter | undefined;
  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(cap);
    await engine?.close().catch(() => undefined);
    await app.close();
  };
  const cap = setTimeout(() => void close(), HARD_CAP_MS + (cypress ? timeoutMs : 0));
  cap.unref();
  try {
    engine = cypress
      ? commandShooter(recipe, repo, { logFile: options.logFile, timeoutMs })
      : await playwrightShooter(recipe);
    return { prepare: engine.prepare, shoot: engine.shoot, close };
  } catch (err) {
    await close();
    throw err;
  }
};
