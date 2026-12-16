/*
 * `once-upon backup`: a dated copy of what the home holds that nothing can rebuild, in a folder outside the home
 * (`backup_dir` in config.json). Each copy is built as `<name>.partial` and renamed when whole, with a manifest of every file's
 * size and sha256 (restore checks them). The two newest copies are kept. The token is never copied (plan.ts).
 */
import os from 'node:os';
import path from 'node:path';
import { lstatSync, readFileSync } from 'node:fs';
import { readConfigValues } from '@once-upon-a-diff/foundation/settings';
import {
  entriesIn,
  readStable,
  sha256Of,
  writeBytes,
} from '@once-upon-a-diff/adapters/stores/fs/backup-files';
import {
  ensureDir,
  moveDir,
  ownerOnly,
  pathExists,
  removeDir,
  writeText,
} from '@once-upon-a-diff/adapters/stores/fs/files';
import { backupSources } from './plan.ts';

export const BACKUP_KEEP = 2;
/** `backup --if-due` does nothing when the newest copy is younger than this. */
export const DUE_AFTER_MS = 20 * 3600 * 1000;
const NAME = /^once-upon-backup-\d{8}-\d{6}$/;
const PARTIAL = /^once-upon-backup-\d{8}-\d{6}\.partial$/;
/** A `.partial` folder older than this is a dead run's (the bridge kills a backup at 10 minutes). */
export const STALE_PARTIAL_MS = 15 * 60 * 1000;

/** Removes the dead runs' `.partial` folders this tool named, directly inside the backup folder. */
function removeStalePartials(dir: string, now: Date): void {
  for (const entry of entriesIn(dir)) {
    if (!entry.isDir || !PARTIAL.test(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (now.getTime() - lstatSync(full).mtimeMs >= STALE_PARTIAL_MS) {
      removeDir(full);
    }
  }
}

/** The sources with `archive/` last: a compaction appends to the archive before it shrinks backlog.jsonl, so a row it moved is then in the copy twice at worst, never in neither. */
const archiveLast = (sources: string[]): string[] => [
  ...sources.filter((file) => !file.startsWith('archive/')),
  ...sources.filter((file) => file.startsWith('archive/')),
];

export interface BackupManifest {
  version: 1;
  createdAt: string;
  /** the home that was copied, and the user's home folder on that machine: restore rewrites paths under them */
  home: string;
  userHome: string;
  files: { path: string; bytes: number; sha256: string }[];
}

/** The folder copies go in: `--to`, else backup_dir in config.json (`~/` allowed); null when neither is set. */
export function backupDirOf(home: string, override?: string): string | null {
  const value = override ?? readConfigValues(home).backup_dir;
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const trimmed = value.trim();
  return path.resolve(
    trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed,
  );
}

const stamp = (when: Date): string => {
  const two = (num: number) => String(num).padStart(2, '0');
  return `${when.getFullYear()}${two(when.getMonth() + 1)}${two(when.getDate())}-${two(when.getHours())}${two(when.getMinutes())}${two(when.getSeconds())}`;
};

/** A copy's manifest, null when the file is missing or is not one. */
export function readManifest(copy: string): BackupManifest | null {
  try {
    const value = JSON.parse(readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
    const valid =
      value?.version === 1 &&
      typeof value.createdAt === 'string' &&
      typeof value.home === 'string' &&
      typeof value.userHome === 'string' &&
      Array.isArray(value.files) &&
      value.files.every(
        (file: Record<string, unknown>) =>
          typeof file?.path === 'string' &&
          typeof file.sha256 === 'string' &&
          typeof file.bytes === 'number',
      );
    return valid ? value : null;
  } catch {
    return null;
  }
}

/** The finished copies in the folder, oldest first: named like one and holding a manifest (anything else there is not ours). */
export function listBackups(dir: string): { name: string; manifest: BackupManifest }[] {
  return entriesIn(dir)
    .filter((entry) => entry.isDir && NAME.test(entry.name))
    .sort((first, second) => first.name.localeCompare(second.name))
    .flatMap((entry) => {
      const manifest = readManifest(path.join(dir, entry.name));
      return manifest ? [{ name: entry.name, manifest }] : [];
    });
}

/** When the newest finished copy was made (ISO), null when there is none. */
export const newestBackupAt = (dir: string): string | null =>
  listBackups(dir).at(-1)?.manifest.createdAt ?? null;

export const isDue = (dir: string, now: Date): boolean => {
  const newest = newestBackupAt(dir);
  return !newest || now.getTime() - Date.parse(newest) >= DUE_AFTER_MS;
};

export interface BackupResult {
  copy: string;
  files: number;
  bytes: number;
  pruned: string[];
}

function copyHomeFiles(home: string, partial: string): BackupManifest['files'] {
  const files: BackupManifest['files'] = [];
  for (const relative of archiveLast(backupSources(home))) {
    let bytes: Buffer;
    try {
      bytes = readStable(path.join(home, relative));
    } catch {
      continue; // gone since the listing (a compaction moved it): not part of this copy
    }
    ensureDir(path.dirname(path.join(partial, relative)), 0o700);
    writeBytes(path.join(partial, relative), bytes);
    files.push({ path: relative, bytes: bytes.length, sha256: sha256Of(bytes) });
  }
  return files;
}

/** Copies the home into a new dated folder under `dir`, then removes all but the `keep` newest copies. */
export function runBackup(
  home: string,
  dir: string,
  { now = new Date(), keep = BACKUP_KEEP }: { now?: Date; keep?: number } = {},
): BackupResult {
  const inside = path.relative(path.resolve(home), dir);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
    throw new Error(`the backup folder ${dir} is inside the home: pick one outside it`);
  }
  const name = `once-upon-backup-${stamp(now)}`;
  const copy = path.join(dir, name);
  const partial = `${copy}.partial`;
  if (pathExists(copy)) {
    throw new Error(`${copy} is already there: a backup was made this second`);
  }
  removeDir(partial);
  removeStalePartials(dir, now);
  ownerOnly(dir);
  ensureDir(partial, 0o700);
  const files = copyHomeFiles(home, partial);
  const manifest: BackupManifest = {
    version: 1,
    createdAt: now.toISOString(),
    home: path.resolve(home),
    userHome: os.homedir(),
    files,
  };
  writeText(path.join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
  if (!moveDir(partial, copy)) {
    throw new Error(`could not move ${partial} to ${copy}`);
  }
  const old = listBackups(dir).slice(0, -Math.max(keep, 1));
  for (const entry of old) {
    removeDir(path.join(dir, entry.name));
  }
  return {
    copy,
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    pruned: old.map((entry) => entry.name),
  };
}
