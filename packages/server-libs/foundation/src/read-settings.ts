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

/**
 * Optional personal settings in config.json, all off or neutral by default:
 *   display_name            the reviewer's name in lines the bridge writes for Claude ("where Sam's reading stopped")
 *   time_zone               an IANA zone for times the CLI prints (default: the system's), time_zone_label its label
 *   checkout_dirs           folders to look in for a repo's checkout (default ["~/Development"]; ONCE_UPON_DEV_DIR overrides)
 *   open_command            argv to open a URL or file, e.g. ["open"] (default: open, xdg-open or start by platform)
 *   gh_unset_github_token   true to drop GITHUB_TOKEN before calling gh, so gh's own (keychain) login is used
 *   house_rules             a Markdown file of your own rules the skills load (default ~/.once-upon/house-rules.md)
 *   listen_idle_minutes     how long a `wait --repo` keeps listening with no page showing one of the repo's stories (default 10;
 *                           it logs when it stops, to <home>/listeners.log). A page in a background tab still counts: it
 *                           sends a "still open" signal about once a minute, so only a closed tab runs the window out
 *   archive_done_days       how many days a backlog card someone added stays in backlog.jsonl once it is done or dropped, before
 *                           `once-upon compact` archives it (default 14; the card's other conditions are in backlog/compact.ts)
 *   backup_dir              a folder outside the home that `once-upon backup` writes dated copies to (none by default: no backup
 *                           until it is set; the bridge makes one a day, `doctor` warns when the newest is over 3 days old)
 *   allowed_hosts           host names the bridge answers besides 127.0.0.1 and localhost (a reverse proxy such as puma-dev
 *                           forwards the name you typed); only these exact names, which keeps DNS rebinding out
 *                           (default ["once-upon.test", "once-upon.fidev.net"])
 *   public_host             the allowed name the extension's Open board button opens the board on, over https (default: the first
 *                           allowed host; "" or "none" prints the 127.0.0.1 address)
 *   board_it2_path          the it2 CLI's path when it isn't on PATH or in iTerm2's app folder (typing into tabs and raising them)
 *   board_sessions_dir      Claude Code's live-session registry (default $CLAUDE_CONFIG_DIR/sessions or ~/.claude/sessions)
 *   board_projects_dir      Claude Code's transcripts, for telling a session with no prompt yet (default $CLAUDE_CONFIG_DIR/projects or ~/.claude/projects)
 *   board_ledger_file       a Markdown file the agent registry appends a line to for each agent event, a log for people and
 *                           scripts (ledger/events.ts ledgerLine); the board does not read it; no default, off when unset
 *   board_progress_file     the same for progress beats (`- <time> <name> <N>/<M> <step>: <note>`); no default, off when unset
 *   board_larmor_dir        optional voice add-on, for people who run Larmor (a voice MCP): its checkout. The board runs its
 *                           `.venv-app/bin/python app/voice_ctl.py` there for everything of Larmor's, and reads none of Larmor's
 *                           files: voice state and what was said (status, log), Pause and Resume, Start and Stop voice.
 *                           Once voice has started in a session today, that session is pinned at the top of the
 *                           board instead of sitting in a column (collapsed while paused or ended). Without it there is no voice
 *                           panel and no buttons
 *   board_done_hours        how long a finished agent stays on the board (default 1)
 *   board_finished_wait_minutes  how long a finished agent (done, failed or stopped) with no card of its parent's sits in
 *                           Done, Research or Waiting, counted from its last event (default 30); an author (kind
 *                           author) in Waiting stays board_done_hours instead
 *   board_worktrees         false to leave git worktrees off the board (default: shown, with a Clean up button on the ones
 *                           whose work is in the main line)
 *   board_worker            false to build the board on the bridge's main thread (default: a worker thread, so a slow build never stalls requests)
 *   board_keep_branches     repos (a name like "widgets" or owner/name) whose branches Clean up never deletes (nothing is
 *                           built in: `repos.<name>.keep_branches` below does the same, per repo)
 *   repos                   per-repo settings the board and the editor both read, keyed by a bare repo name or owner/name
 *                           (any case): {"larmor": {"skips_review": true, "stories": false, "deploy": "local"},
 *                           "everfi-frontend": {"stories": true, "deploy": "pr", "keep_branches": true}}.
 *                           skips_review: finished work is Ready to ship, not Ready for your review; stories: the repo's work
 *                           gets a story; deploy: "local" (its own deploy command) or "pr"; keep_branches: Clean up never
 *                           deletes its branches. All optional; a wrong type is dropped. `once-upon repo settings` prints them
 *   repo_aliases            {"typo/repo": "right/repo"}: a repo typed the first way reads as the second everywhere
 *                           (keys, lanes, cards); rows on disk keep their spelling. None set, none aliased
 *   extension_ids           more extension IDs the bridge answers (a store install, an older unpacked copy); the
 *                           fixed unpacked ID is always allowed
 * Read without creating config.json, so a missing file just means the defaults.
 */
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
