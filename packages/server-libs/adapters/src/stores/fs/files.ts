/*
 * File writes that are not JSON documents: folders, appended log lines, copies, removals and permissions. Anything in the
 * bridge that changes a file or folder goes through here or through json-file.ts, so a lint rule can keep the
 * services and the apps from reaching for `node:fs` writes themselves (configs/eslint.side-effects.mjs).
 */
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Makes the folder (and its parents) if it is missing, the user's alone (0700) unless `mode` says otherwise. The mode applies
 * only to a folder this call makes, so a reader that never calls this changes nothing, and the first write to a home that is
 * not there yet makes it owner-only.
 */
export function ensureDir(dir: string, mode = 0o700): void {
  mkdirSync(dir, { recursive: true, mode });
}

/** Makes the folder if it's missing, and makes it the user's alone (0700) even when it was there already. */
export function ownerOnly(dir: string): void {
  ensureDir(dir, 0o700);
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* not ours to change: leave it */
  }
}

/** Appends text to a file, making it when it is missing. `mode` applies when the file is made. */
export function appendText(file: string, text: string, mode?: number): void {
  appendFileSync(file, text, mode === undefined ? undefined : { mode });
}

/** Writes a file's whole text in place (not atomically: json-file.ts has the atomic writers). */
export function writeText(file: string, text: string, mode?: number): void {
  writeFileSync(file, text, mode === undefined ? undefined : { mode });
}

/** Makes a new folder in the system's temp area (`prefix` and a random tail) and returns its path. */
export function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Removes a file, with no error when it is not there. */
export function removeFile(file: string): void {
  rmSync(file, { force: true });
}

/** Sets a file's permissions. */
export function restrictFile(file: string, mode: number): void {
  chmodSync(file, mode);
}

/** Copies a file. */
export function copyFile(src: string, dest: string): void {
  copyFileSync(src, dest);
}

/** Whether a file or folder is there. */
export function pathExists(target: string): boolean {
  return existsSync(target);
}

/** A file's size in bytes, 0 when it is not there. */
export function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** A string that changes when the file does (its mtime and size), empty when it is not there: a cheap look for "did it change". */
export function fileStamp(file: string): string {
  try {
    const { mtimeMs, size } = statSync(file);
    return `${mtimeMs}:${size}`;
  } catch {
    return '';
  }
}

/** Empties a file in place: the same inode, so a process that holds it open for appending carries on at the new end. */
export function truncateFile(file: string): void {
  truncateSync(file, 0);
}

/** Removes a folder and everything in it, with no error when it is not there. */
export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * Moves a file into a folder (made if missing), keeping its name; a file that is not there is fine. A name already taken there is
 * never overwritten: the file goes in as `<name minus .notes.md or its extension>.<YYYY-MM-DD>.<ext>`, then `...-2`, `-3`.
 * Returns whether it moved.
 */
export function moveFileInto(file: string, dir: string): boolean {
  if (!existsSync(file)) {
    return false;
  }
  ensureDir(dir, 0o755);
  const name = file.slice(file.lastIndexOf('/') + 1);
  renameSync(file, `${dir}/${freeName(dir, name)}`);
  return true;
}

function freeName(dir: string, name: string): string {
  if (!existsSync(`${dir}/${name}`)) {
    return name;
  }
  const ext = name.endsWith('.notes.md') ? '.notes.md' : path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  const day = new Date().toISOString().slice(0, 10);
  let candidate = `${stem}.${day}${ext}`;
  for (let copy = 2; existsSync(`${dir}/${candidate}`); copy++) {
    candidate = `${stem}.${day}-${copy}${ext}`;
  }
  return candidate;
}

/** The names of the plain files directly in a folder, [] when it is not there. */
export function fileNamesIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** The paths of the folders directly in a folder, [] when it is not there. */
export function folderPathsIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/** Moves a folder to a new path on the same filesystem (a rename), making the parent first; false when the path is taken or the move failed. */
export function moveDir(source: string, target: string): boolean {
  if (existsSync(target)) {
    return false;
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    renameSync(source, target);
    return true;
  } catch {
    return false;
  }
}

export function moveAside(file: string): string {
  const stamp = Date.now();
  for (let attempt = 0; ; attempt++) {
    const target = `${file}.broken-${stamp}-${attempt}`;
    if (!existsSync(target)) {
      renameSync(file, target);
      return target;
    }
  }
}

/** The two reads a slow-prone scan needs, async so a timer can fire between them; a test gives slow ones. */
export interface AsyncReads {
  readdir(dir: string): Promise<string[]>;
  readFile(file: string): Promise<string>;
}

/** The real reads. */
export const asyncReads: AsyncReads = {
  readdir: (dir) => readdir(dir),
  readFile: (file) => readFile(file, 'utf8'),
};
