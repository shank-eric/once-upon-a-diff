/**
 * Where the bridge keeps things, and its port and token.
 *
 *   ~/.once-upon/                   ONCE_UPON_HOME overrides it
 *     token                        the bridge token (and what every page key is derived from), mode 600: one line, never printed
 *     config.json                  {port, ...personal settings (readSettings)}, mode 600: safe to print, it holds no secret
 *     house-rules.md               optional: your own rules, which the skills read and follow
 *     prefs.json                   page settings that hold across stories and restarts: {hideWhitespace, diffView,
 *                                  layout}
 *     inbox.jsonl                  questions, notes and answers, one JSON object a line
 *     cursors/<consumer>.json      how far each reader (a Claude session, a hook) has read the inbox
 *     state/<story id>/            what the bridge records per story: ui.json, position.json, viewed.json, notes.json,
 *                                  fix-settings.json, working.json
 *     <owner>-<repo>-<N>/          a story once-upon published (chapters.json, file-map.json, meta.json)
 *     local-<repo>-<branch>/       a local-commits story made by `once-upon local`
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PORT } from '@once-upon-a-diff/terms/bridge-port';
import { setRepoAliases } from '@once-upon-a-diff/terms/ids';
import {
  readJson,
  writeFileAtomic,
  writeFileIfAbsent,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import {
  ownerOnly,
  ensureDir,
  restrictFile,
  copyFile,
} from '@once-upon-a-diff/adapters/stores/fs/files';

/** config.json's port and any personal settings (readSettings), and the token, which lives in the token file. */
export interface Config {
  token: string;
  port: number;
  [key: string]: unknown;
}

export function homeDir(): string {
  return process.env.ONCE_UPON_HOME || path.join(os.homedir(), '.once-upon');
}

/** One of a story's state files, <home>/state/<key>/<name>. Only names the path: a read leaves no folder behind. */
export function stateFile(home: string, key: string, name: string): string {
  return path.join(home, 'state', key, name);
}

/** The same path, with its folder made, for a writer to write into. */
export function stateFileToWrite(home: string, key: string, name: string): string {
  ensureDir(path.join(home, 'state', key));
  return stateFile(home, key, name);
}

export const newToken = () => randomBytes(24).toString('base64url');

/** The token file: <home>/token, one line, mode 600. Where the token lives; config.json holds none. */
export const tokenFile = (home = homeDir()): string => path.join(home, 'token');

/** The token file's token (its trailing newline trimmed), or '' when the file is missing, empty or unreadable. */
function readTokenFile(home: string): string {
  try {
    return readFileSync(tokenFile(home), 'utf8').trim();
  } catch {
    return '';
  }
}

/** The file's mode in octal text ('600'), or null when it is not there. */
export function modeOfFile(file: string): string | null {
  try {
    return (statSync(file).mode & 0o777).toString(8);
  } catch {
    return null;
  }
}

/** A parsed config.json that is a plain object, else null (missing, empty, unparseable, an array or a scalar). */
function readConfigObject(home: string): Partial<Config> | null {
  const cfg = readJson<unknown>(path.join(home, 'config.json'), null);
  const object =
    cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? (cfg as Partial<Config>) : null;
  setRepoAliases(object?.repo_aliases);
  return object;
}

/**
 * What the config says now, for a command that only reads: the port defaults to DEFAULT_PORT and the token is '' when there
 * is none. The token is the token file's, never config.json's.
 * A missing, unparseable or non-object config.json reads as empty. Writes, makes and changes the mode of nothing:
 * `loadConfig` is the writer, for the commands that hand out or use the token.
 */
export function readConfig(home = homeDir()): Config {
  const saved = readConfigObject(home) ?? {};
  return {
    ...saved,
    token: readTokenFile(home),
    port: saved.port || DEFAULT_PORT,
  };
}

/** Every setting config.json holds, with the port defaulted and the token left out (it is not a setting: `readConfig` has it). */
export function readConfigValues(home = homeDir()): Record<string, unknown> {
  const { token: _token, ...saved } = readConfigObject(home) ?? {};
  return { ...saved, port: saved.port || DEFAULT_PORT };
}

/**
 * Writes the token file, replacing what is there (`once-upon token --rotate`). The new token lands whole through a rename,
 * mode 600; config.json is not touched.
 */
export function saveToken(token: string, home = homeDir()): void {
  ownerOnly(home);
  const file = tokenFile(home);
  writeFileAtomic(file, `${token}\n`, 0o600);
  restrictFile(file, 0o600);
}

/**
 * Makes the token file with this token when it is not there, and returns the token the file holds: the winner's when another
 * process made it first (two commands on a fresh home each mint a token, and only one may stand). An empty file counts as
 * missing and is replaced.
 */
function claimToken(token: string, home: string): string {
  const file = tokenFile(home);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (writeFileIfAbsent(file, `${token}\n`, 0o600)) {
      return token;
    }
    const held = readTokenFile(home);
    if (held) {
      return held;
    }
    // there but empty (a hand edit or a crash from an older tool): replace it
    saveToken(token, home);
  }
  return readTokenFile(home) || token;
}

function keepUnreadableConfig(file: string, home: string): void {
  // a crash or a bad edit left it empty or unparseable: saving a fresh one would wipe every setting in it
  const keep = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFile(file, keep);
  restrictFile(keep, 0o600); // it may hold a token we could not parse out
  const newTokenNote = readTokenFile(home) ? '' : ' (new token)';
  console.error(
    `once-upon: ${file} is empty or not JSON. Kept a copy at ${keep} and started a fresh one${newTokenNote}.`,
  );
}

function tokenForLoad(home: string, file: string, cfg: Partial<Config> | null): string {
  const token = readTokenFile(home);
  if (token) {
    if (modeOfFile(tokenFile(home)) !== '600') {
      restrictFile(tokenFile(home), 0o600);
    }
    return token;
  }
  if (cfg && 'token' in cfg) {
    console.error(
      `once-upon: ${tokenFile(home)} was missing and ${file} held a token, which is no longer read. Made a new token (once-upon token, in a terminal, shows it); paste it into the extension.`,
    );
  }
  return claimToken(newToken(), home);
}

function rewriteConfig(home: string): Partial<Config> {
  // read it again just before the rewrite, and take out only the token: a hand edit made since is kept
  const cfg = readConfigObject(home) ?? {};
  saveConfig({ ...cfg, port: cfg.port || DEFAULT_PORT }, home);
  return readConfigObject(home) ?? {};
}

/**
 * Reads the config, making what is missing: the token file with a fresh random token the first time, and config.json with the
 * port. A token key in config.json is never read: it is taken out, and with no token file a new token is made (with a note on
 * stderr). The writer: a read-only command uses `readConfig`.
 */
export function loadConfig(home = homeDir()): Config {
  ownerOnly(home);
  const file = path.join(home, 'config.json');
  const read = readConfigObject(home);
  if (existsSync(file) && !read) {
    keepUnreadableConfig(file, home);
  }
  const token = tokenForLoad(home, file, read);
  const cfg = !read || 'token' in read || !read.port ? rewriteConfig(home) : read;
  return { ...cfg, token, port: cfg.port || DEFAULT_PORT };
}

/** Writes config.json, mode 600, without a `token`: the token is kept in the token file, never here (`saveToken`). */
export function saveConfig(cfg: Partial<Config>, home = homeDir()): void {
  ownerOnly(home);
  const file = path.join(home, 'config.json');
  const { token: _token, ...rest } = cfg;
  writeFileAtomic(file, JSON.stringify(rest, null, 2) + '\n', 0o600);
  restrictFile(file, 0o600);
}
