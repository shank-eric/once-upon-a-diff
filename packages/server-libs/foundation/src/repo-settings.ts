import { repoKey } from '@once-upon-a-diff/terms/ids';
import { repoName } from '@once-upon-a-diff/terms/text';

/** What config.json's `repos` block says about one repo; every field is optional and a wrong type is dropped. */
export interface RepoSettings {
  /** finished work skips review and is Ready to ship (the board's row 6) */
  skips_review?: boolean;
  /** whether the repo's work gets a story (unset: the editor's profile prose decides) */
  stories?: boolean;
  /** `local` deploys by the repo's own deploy command; `pr` ships through a pull request (unset: the profile decides) */
  deploy?: 'local' | 'pr';
  /** Clean up never deletes this repo's branches */
  keep_branches?: boolean;
  /** the repo's deploy runs the full gate (suite, whole-repo typecheck, lint), so an author's brief defers them to it */
  deploy_gate?: boolean;
  /** how `once-upon story shoot` serves the repo's app to shoot a chapter's screens (every field a string) */
  screens?: ScreensSettings;
}

/**
 * The recipe of `RepoSettings.screens`. The default engine (`playwright`) needs `start`; the `cypress` engine runs the repo's own
 * spec through `command` and needs that instead (`start` is then optional: a spec may visit an env that is already served).
 */
export interface ScreensSettings {
  engine?: 'playwright' | 'cypress';
  start?: string;
  /** the engine `cypress`'s whole command, run in the repo (shell) */
  command?: string;
  /** seconds the `cypress` command may run (at most 900; unset: 600) */
  timeout?: number;
  ready?: string;
  setup?: string;
  env_file?: string;
  source?: 'mocks' | 'local-stack';
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const REPO_FLAGS = ['skips_review', 'stories', 'keep_branches', 'deploy_gate'] as const;

/** The most seconds a `cypress` command may be given. */
const MAX_COMMAND_SECONDS = 900;

/** The optional fields of a `screens` recipe, each kept only when of the right type. */
function screensExtras(value: Record<string, unknown>): ScreensSettings {
  const screens: ScreensSettings = {};
  for (const field of ['start', 'command', 'ready', 'setup', 'env_file'] as const) {
    if (typeof value[field] === 'string' && value[field]) {
      screens[field] = value[field];
    }
  }
  if (typeof value.timeout === 'number' && value.timeout > 0 && Number.isFinite(value.timeout)) {
    screens.timeout = Math.min(value.timeout, MAX_COMMAND_SECONDS);
  }
  if (value.source === 'mocks' || value.source === 'local-stack') {
    screens.source = value.source;
  }
  return screens;
}

/** A repo's `screens` recipe: its engine's required command (`start`, or `command` for cypress) and the optional fields; null without it. */
function screensOf(value: unknown): ScreensSettings | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const engine = value.engine ?? 'playwright';
  if (engine !== 'playwright' && engine !== 'cypress') {
    return null;
  }
  const required = engine === 'cypress' ? value.command : value.start;
  if (typeof required !== 'string' || !required.trim()) {
    return null;
  }
  const screens = screensExtras(value);
  return value.engine === undefined ? screens : { engine, ...screens };
}

/** One repo's entry, with every field of the wrong type dropped. */
function readRepoEntry(entry: Record<string, unknown>): RepoSettings {
  const settings: RepoSettings = {};
  for (const field of REPO_FLAGS) {
    if (typeof entry[field] === 'boolean') {
      settings[field] = entry[field];
    }
  }
  if (entry.deploy === 'local' || entry.deploy === 'pr') {
    settings.deploy = entry.deploy;
  }
  const screens = screensOf(entry.screens);
  if (screens) {
    settings.screens = screens;
  }
  return settings;
}

export const readRepos = (value: unknown): Record<string, RepoSettings> => {
  const repos: Record<string, RepoSettings> = {};
  for (const [key, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    if (key.trim() && isPlainObject(raw)) {
      repos[key.trim().toLowerCase()] = readRepoEntry(raw);
    }
  }
  return repos;
};

/** A repo ships by pull request unless its settings say it skips review or deploys locally: a repo with no entry is a PR repo. */
export const shipsByPr = (settings: RepoSettings): boolean =>
  !(settings.skips_review || settings.deploy === 'local');

/**
 * One repo's settings from `readSettings(...).repos`: an owner/name entry first, then the bare name, in any case; `{}` when none.
 * A bare repo name (no owner, as `once-upon repo settings larmor` types it) also finds an owner/name entry by its name part.
 */
export function repoSettings(
  settings: { repos: Record<string, RepoSettings> },
  repo: string | null | undefined,
): RepoSettings {
  if (!repo) {
    return {};
  }
  const exact = settings.repos[repoKey(repo)];
  if (exact) {
    return exact;
  }
  if (repo.includes('/')) {
    return settings.repos[repoName(repo).toLowerCase()] ?? {};
  }
  const bare = repo.trim().toLowerCase();
  const key = Object.keys(settings.repos).find((one) => repoName(one).toLowerCase() === bare);
  return settings.repos[bare] ?? (key ? settings.repos[key] : undefined) ?? {};
}
