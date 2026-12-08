/*
 * The file reads and writes a backup and a restore make: one file copied whole (read again when it grew while it was read, so
 * a log that is being appended to is not cut in the middle of what the copy sees), bytes written, a folder tree listed
 * without following links.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, lstatSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The bytes of a file, read again while its size changes between the stat before and the one after (three tries, then as read). */
export function readStable(file: string, tries = 3, beforeRead: () => void = () => {}): Buffer {
  let bytes = Buffer.alloc(0);
  for (let attempt = 0; attempt < tries; attempt++) {
    const before = statSync(file).size;
    beforeRead();
    bytes = readFileSync(file);
    if (statSync(file).size === before && bytes.length === before) {
      break;
    }
  }
  return bytes;
}

/** Writes bytes to a file (its folder must be there), mode 600 for a file the user alone reads. */
export function writeBytes(file: string, bytes: Buffer, mode = 0o600): void {
  writeFileSync(file, bytes, { mode });
}

export const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Every plain file under a folder, as paths relative to it (links are skipped, never followed); [] when it is not there. */
export function filesUnder(dir: string, within = ''): string[] {
  let entries;
  try {
    entries = readdirSync(path.join(dir, within), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const relative = path.join(within, entry.name);
    if (entry.isDirectory()) {
      return filesUnder(dir, relative);
    }
    return entry.isFile() ? [relative] : [];
  });
}

/** The names directly in a folder with whether each is a folder (a link is neither); [] when it is not there. */
export function entriesIn(dir: string): { name: string; isDir: boolean; isFile: boolean }[] {
  try {
    return readdirSync(dir).map((name) => {
      const info = lstatSync(path.join(dir, name));
      return { name, isDir: info.isDirectory(), isFile: info.isFile() };
    });
  } catch {
    return [];
  }
}
