import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import os from 'node:os';
import path from 'node:path';
import { setRepoAliases } from '@once-upon-a-diff/terms/ids';
import { readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { homeDir } from './config.ts';
import { readRepos, type RepoSettings } from './repo-settings.ts';

/** The extension's ID wherever it's loaded unpacked from: the manifest's fixed key (packages/client/extension/wxt.config.ts). */
export const UNPACKED_EXTENSION_ID = 'faaibhigocihefldbmdgchcnnclalkmo';
const EXTENSION_ID = /^[a-p]{32}$/;

/** The folders to look for checkouts in: ONCE_UPON_DEV_DIR (tests), else checkout_dirs, else ~/Development. */
function checkoutDirsOf(dirs: string[]): string[] {
  if (process.env.ONCE_UPON_DEV_DIR) {
    return [process.env.ONCE_UPON_DEV_DIR];
  }
  return dirs.length ? dirs : [path.join(os.homedir(), 'Development')];
}

/** Branches that are not a unit of work of their own. */
/** Whether a branch can name one piece of work: a feature branch, never a default branch or a detached HEAD (no branch). */
export const isFeatureBranch = (branch: string | null | undefined): branch is string =>
  !!branch && !NON_WORK_BRANCHES.has(branch);

/** The names the bridge answers when a reverse proxy forwards them (puma-dev's *.test and *.fidev.net). */
const DEFAULT_HOSTS = ['once-upon.test', 'once-upon.fidev.net'];

/** The strings of a list setting that pass `keep` (nothing when the setting is not a list). */
const stringsOf = (value: unknown, keep: (item: string) => boolean): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && keep(item))
    : [];

/** A setting that is a string with something in it, else null. */
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** A setting that is a string with something in it besides spaces, trimmed, else null. */
const trimmedText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** A setting that is a number above zero, else null. */
const positiveNumber = (value: unknown): number | null =>
  typeof value === 'number' && value > 0 ? value : null;

const expand = (dirPath: string): string =>
  dirPath.startsWith('~/') ? path.join(os.homedir(), dirPath.slice(2)) : dirPath;

/** A setting that names a file or folder (a leading `~/` is the home folder), else null. */
const pathSetting = (value: unknown): string | null => {
  const named = text(value);
  return named === null ? null : expand(named);
};

/** Claude Code's own folder (`name` inside $CLAUDE_CONFIG_DIR or ~/.claude), unless the setting names another. */
const claudeDirSetting = (value: unknown, name: string): string =>
  pathSetting(value) ??
  path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), name);

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** The allowed name the Open board button uses: the one asked for when it is allowed, else the first; null when asked for none. */
const publicHostOf = (wanted: string | null, allowed: string[]): string | null =>
  wanted === '' || wanted === 'none'
    ? null
    : ((wanted && allowed.includes(wanted) ? wanted : allowed[0]) ?? null);

/** The names the bridge answers, the one the extension's Open board button opens, and whether config.json named it. */
function readHosts(cfg: Record<string, unknown>) {
  const named = Array.isArray(cfg.allowed_hosts)
    ? stringsOf(cfg.allowed_hosts, (name) => HOST_RE.test(name))
    : DEFAULT_HOSTS;
  const allowedHosts = named.map((name) => name.toLowerCase());
  const wanted = typeof cfg.public_host === 'string' ? cfg.public_host.trim().toLowerCase() : null;
  const publicHost = publicHostOf(wanted, allowedHosts);
  // named in config.json, so used as set; unset, the default name is used only where it resolves to this machine
  const publicHostSet = !!wanted && wanted !== 'none' && publicHost === wanted;
  return { allowedHosts, publicHost, publicHostSet };
}

/** The board's settings: `repos` is read already, since a repo's `keep_branches` joins the `board_keep_branches` list. */
function readBoard(cfg: Record<string, unknown>, repos: Record<string, RepoSettings>) {
  const keepNames = stringsOf(cfg.board_keep_branches, (name) => !!name.trim()).map((name) =>
    name.trim().toLowerCase(),
  );
  const keptByRepo = Object.entries(repos)
    .filter(([, entry]) => entry.keep_branches)
    .map(([key]) => key);
  return {
    it2Path: pathSetting(cfg.board_it2_path),
    sessionsDir: claudeDirSetting(cfg.board_sessions_dir, 'sessions'),
    projectsDir: claudeDirSetting(cfg.board_projects_dir, 'projects'),
    ledgerFile: pathSetting(cfg.board_ledger_file),
    progressFile: pathSetting(cfg.board_progress_file),
    larmorDir: pathSetting(cfg.board_larmor_dir),
    doneHours: positiveNumber(cfg.board_done_hours) ?? 1,
    finishedWaitMinutes: positiveNumber(cfg.board_finished_wait_minutes) ?? 30,
    worktrees: cfg.board_worktrees !== false,
    worker: cfg.board_worker !== false,
    keepBranches: [...new Set([...keepNames, ...keptByRepo])],
  };
}

export function readSettings(home = homeDir()) {
  const cfg = readJson<Record<string, unknown>>(path.join(home, 'config.json'), {}) || {};
  setRepoAliases(cfg.repo_aliases);
  const repos = readRepos(cfg.repos);
  return {
    displayName: trimmedText(cfg.display_name),
    timeZone: text(cfg.time_zone) ?? undefined,
    timeZoneLabel: typeof cfg.time_zone_label === 'string' ? cfg.time_zone_label : null,
    checkoutDirs: checkoutDirsOf(stringsOf(cfg.checkout_dirs, (dir) => !!dir).map(expand)),
    openCommand:
      Array.isArray(cfg.open_command) && cfg.open_command.length
        ? cfg.open_command.map(String)
        : null,
    unsetGithubToken: cfg.gh_unset_github_token === true,
    repoListenerIdleMinutes: positiveNumber(cfg.listen_idle_minutes),
    archiveDoneDays: positiveNumber(cfg.archive_done_days) ?? 14,
    ...readHosts(cfg),
    board: readBoard(cfg, repos),
    repos,
    extensionIds: [
      UNPACKED_EXTENSION_ID,
      ...stringsOf(cfg.extension_ids, (id) => EXTENSION_ID.test(id)),
    ],
  };
}
