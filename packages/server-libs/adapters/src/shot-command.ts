/*
 * The `cypress` shot engine of `once-upon story shoot`: a repo that already has a browser-test stack (its own login, its own
 * config) shoots with it. The recipe's `command` runs once, in the repo, in a process group of its own, with the screens to shoot in
 * a JSON file (`ONCE_UPON_SHOTS_INPUT`) and a folder to leave PNGs in (`ONCE_UPON_SHOTS_DIR`, also set with the `CYPRESS_` prefix
 * Cypress needs to hand them to a spec). Each shot is the file `<name>.png` anywhere under that folder (Cypress nests them under the
 * spec's name); an optional `<name>.json` beside it, `{ "status"?, "alerts"? }`, reports an error page the way Playwright's alert
 * scan does. The command's output goes to a log file, never to the terminal. docs/shot-engines.md is the contract for a spec.
 */
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeText } from './stores/fs/files.ts';
import { envOf, spawnGroup, type Group } from './shot-app.ts';
import type { ShotRequest, Shooter } from './shot-types.ts';

const ENGINE = 'cypress';
const DEFAULT_SECONDS = 600;
const MAX_SECONDS = 900;
const TAIL_LINES = 3;
const TAIL_CHARS = 300;

/** What of a repo's `screens` setting the command engine reads. */
export interface CommandRecipe {
  command?: string;
  ready?: string;
  env_file?: string;
}

/** How many milliseconds the command may run: the recipe's seconds, at most 900, else 600. */
export function commandTimeoutMs(seconds: number | undefined): number {
  const wanted = typeof seconds === 'number' && seconds > 0 ? seconds : DEFAULT_SECONDS;
  return Math.min(wanted, MAX_SECONDS) * 1000;
}

/** The JSON the command reads: the viewport and height limit, and every screen's name, url and whether it asks for the whole page. */
export function shotInput(requests: ShotRequest[]): {
  viewport: ShotRequest['viewport'];
  maxHeight: number;
  screens: { key: string; name: string; url: string; full: boolean }[];
} {
  const [first] = requests;
  return {
    viewport: first?.viewport ?? { width: 1280, height: 800 },
    maxHeight: first?.maxHeight ?? 4000,
    screens: requests.map(({ key, name, url, fullPage }) => ({ key, name, url, full: fullPage })),
  };
}

const KINDS: Record<string, 'png' | 'json' | undefined> = { '.png': 'png', '.json': 'json' };

/** The PNGs and sidecar JSON files under `folder` at any depth, by file stem (the first of two with one stem, in path order). */
export function findShots(folder: string): { png: Map<string, string>; json: Map<string, string> } {
  const found = { png: new Map<string, string>(), json: new Map<string, string>() };
  const files = (readdirSync(folder, { recursive: true }) as string[]).sort();
  for (const rel of files) {
    const { name, ext } = path.parse(rel);
    const kind = KINDS[ext];
    if (kind && !found[kind].has(name)) {
      found[kind].set(name, path.join(folder, rel));
    }
  }
  return found;
}

/** The end of a log, for a gap line: its last lines without color codes, at most 300 characters. */
export function logTail(file: string): string {
  try {
    const lines = readFileSync(file, 'utf8')
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.slice(-TAIL_LINES).join(' | ').slice(-TAIL_CHARS);
  } catch {
    return '';
  }
}

interface Ended {
  code: number | null;
  timedOut: boolean;
}

/** Waits for the command's shell to exit, or for the limit; rejects when it cannot start at all. */
function ended(group: Group, limitMs: number): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ code: null, timedOut: true }), limitMs);
    group.child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    group.child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut: false });
    });
  });
}

/** The engine for `recipe.command`; `prepare` runs it once and `shoot` hands back what it left. */
export function commandShooter(
  recipe: CommandRecipe,
  repo: string,
  options: { logFile?: string; timeoutMs: number },
): Shooter {
  if (!recipe.command) {
    throw new Error(`the ${ENGINE} engine needs the screens recipe's \`command\``);
  }
  const command = recipe.command;
  // Cypress empties its screenshots folder before a run, so the input and the log live beside it, not in it
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'once-upon-shots-'));
  const shotsDir = path.join(scratch, 'shots');
  const inputFile = path.join(scratch, 'shots-input.json');
  const logFile = options.logFile ?? path.join(scratch, 'engine.log');
  let outcome: (Ended & { shots: ReturnType<typeof findShots> }) | undefined;

  async function prepare(requests: ShotRequest[]): Promise<void> {
    mkdirSync(shotsDir, { recursive: true });
    writeText(inputFile, JSON.stringify(shotInput(requests)));
    const vars: Record<string, string> = {
      ONCE_UPON_SHOTS_INPUT: inputFile,
      ONCE_UPON_SHOTS_DIR: shotsDir,
      ...(recipe.ready ? { ONCE_UPON_SHOTS_BASE_URL: recipe.ready } : {}),
    };
    const prefixed = Object.fromEntries(
      Object.entries(vars).map(([name, value]) => [`CYPRESS_${name}`, value]),
    );
    const env = { ...process.env, ...envOf(recipe.env_file), ...vars, ...prefixed };
    const log = openSync(logFile, 'w');
    let group: Group;
    try {
      group = spawnGroup(command, { cwd: repo, env, stdio: ['ignore', log, log] });
    } finally {
      closeSync(log);
    }
    let end: Ended;
    try {
      end = await ended(group, options.timeoutMs);
    } finally {
      await group.stop();
    }
    outcome = { ...end, shots: findShots(shotsDir) };
  }

  /** Why `request` has no shot: how the command ended, and where its log is. */
  function whyNone(request: ShotRequest): string {
    const how = endedHow(outcome, options.timeoutMs);
    const tail = logTail(logFile);
    return `the ${ENGINE} run ${how} and made no shot for it (${request.key}; log: ${logFile}${tail ? `; last lines: ${tail}` : ''})`;
  }

  return {
    prepare,
    async shoot(request) {
      const file = outcome?.shots.png.get(request.name);
      if (!file) {
        throw new Error(outcome ? whyNone(request) : `the ${ENGINE} run has not happened`);
      }
      const sidecar = outcome?.shots.json.get(request.name);
      const said = sidecar ? sidecarOf(sidecar) : {};
      return { file, status: said.status ?? 200, alerts: said.alerts ?? '' };
    },
    async close() {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

/** How the command ended, for a gap line. */
function endedHow(end: Ended | undefined, limitMs: number): string {
  if (end?.timedOut) {
    return `passed its ${limitMs / 1000} s limit`;
  }
  return end?.code === 0 ? 'finished' : `exited ${end?.code ?? 'by a signal'}`;
}

/** A sidecar's `status` and `alerts`, each only when of the right type; an unreadable file says nothing. */
function sidecarOf(file: string): { status?: number; alerts?: string } {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      ...(typeof raw.status === 'number' ? { status: raw.status } : {}),
      ...(typeof raw.alerts === 'string' ? { alerts: raw.alerts } : {}),
    };
  } catch {
    return {};
  }
}
