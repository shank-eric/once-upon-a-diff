/*
 * JSON files in the bridge's home and story folders: read with a fallback,
 * written pretty-printed. Writes go through a temp file and a rename, so a reader (or a
 * crash, or a second writer) never sees half a file.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  copyFileSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';

/** The parsed file, or the fallback when it's missing or isn't JSON. */
export function readJson<T = unknown>(file: string, fallback: T | null = null): T | null {
  try {
    // the file's shape is the caller's to check: the bridge wrote it, or a person may have edited it
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Missing, bad JSON or parsed; any other read error (EACCES, EIO) throws, so a caller never mistakes it for bad JSON. */
export type JsonRead = { kind: 'missing' } | { kind: 'bad' } | { kind: 'ok'; value: unknown };
export function readJsonChecked(file: string): JsonRead {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing' };
    }
    throw error;
  }
  try {
    return { kind: 'ok', value: JSON.parse(text) };
  } catch {
    return { kind: 'bad' };
  }
}

const reads = { count: 0 };
/** How many files `readJsonCached` has read from disk (not answered from what it kept). */
export const cachedJsonReads = reads;
const parsed = new Map<string, { stamp: string; value: unknown }>();

/** Most files kept at once: past it, the oldest kept are dropped. */
const MAX_KEPT = 5000;
/** How often a read from disk also drops the entries whose file is gone. */
const PRUNE_EVERY_MS = 60_000;
let prunedAt = 0;

/** Drops every kept parse whose file is gone (a deleted or compacted story), then the oldest past `MAX_KEPT`. */
export function forgetGoneJson(): void {
  prunedAt = Date.now();
  for (const key of parsed.keys()) {
    if (!existsSync(key)) {
      parsed.delete(key);
    }
  }
  for (const key of parsed.keys()) {
    if (parsed.size <= MAX_KEPT) {
      break;
    }
    parsed.delete(key);
  }
}

/**
 * `readJson` for a file read again and again (a story's meta.json on every board build): the parse is kept per path and
 * reused while the file's mtime, size and inode are the same (a write here is a rename, so it changes the inode). Each
 * caller gets its own copy, so changing what it got never changes what is kept. A missing or unparsable file answers
 * the fallback and keeps nothing. `cachedJsonReads` counts the files actually read, for tests.
 */
export function readJsonCached<T = unknown>(file: string, fallback: T | null = null): T | null {
  let stamp: string;
  try {
    const stat = statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch (error) {
    // a file that is gone is forgotten; any other miss keeps what it had
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      parsed.delete(file);
    }
    return fallback;
  }
  const kept = parsed.get(file);
  if (kept?.stamp === stamp) {
    return structuredClone(kept.value) as T;
  }
  reads.count += 1;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as T;
    if (Date.now() - prunedAt > PRUNE_EVERY_MS) {
      forgetGoneJson();
    }
    parsed.set(file, { stamp, value });
    return structuredClone(value);
  } catch {
    parsed.delete(file);
    return fallback;
  }
}

/**
 * Writes the text through a temp file in the same folder and a rename. The temp name is its own for
 * each write (pid plus random), so writers at the same moment never share one. `mode` is the file's
 * permissions (0o600 for a secret); without one, an existing file keeps the mode it has. The temp
 * is flushed to disk before the rename, so a crash leaves the old file or the new one, not an empty one.
 * The rename replaces whatever is at `file`: a symlink there is swapped for a regular file, not written through.
 */
export function writeFileAtomic(file: string, text: string, mode?: number): void {
  const temp = tempName(file);
  const want = mode ?? modeOf(file);
  try {
    const handle = openSync(temp, 'wx', want);
    try {
      writeSync(handle, text);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    if (want !== undefined) {
      chmodSync(temp, want); // the umask can narrow the mode openSync was given
    }
    renameSync(temp, file);
  } catch (err) {
    discard(temp);
    throw err;
  }
}

/**
 * `writeFileAtomic` off the event loop: the same temp file, mode rules, flush before the rename and cleanup on failure, but each
 * step is an async call, so the flush (slow on a loaded disk) never stalls the caller's loop. Two calls for one file are not
 * ordered here: a caller that needs the later one to win waits for the earlier (see BoardLooksWriter).
 */
export async function writeFileAtomicAsync(
  file: string,
  text: string,
  mode?: number,
): Promise<void> {
  const temp = tempName(file);
  const want = mode ?? modeOf(file);
  try {
    const handle = await open(temp, 'wx', want);
    try {
      await handle.writeFile(text);
      await handle.sync();
      if (want !== undefined) {
        await handle.chmod(want); // the umask can narrow the mode open was given
      }
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (err) {
    await unlink(temp).catch(() => undefined);
    throw err;
  }
}

/**
 * Makes the file with this text only if nothing is there, and says whether it did. The text is written to a temp file and linked
 * into place, so a reader sees the whole file or none, and of two writers at the same moment exactly one gets true.
 */
export function writeFileIfAbsent(file: string, text: string, mode?: number): boolean {
  const temp = tempName(file);
  try {
    const handle = openSync(temp, 'wx', mode);
    try {
      writeSync(handle, text);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    if (mode !== undefined) {
      chmodSync(temp, mode);
    }
    try {
      linkSync(temp, file);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        return false;
      }
      throw err;
    }
  } finally {
    discard(temp);
  }
}

/** Copies a file to `dest` through a temp file and a rename, so a reader never sees half of it. */
export function copyFileAtomic(src: string, dest: string): void {
  const temp = tempName(dest);
  try {
    copyFileSync(src, temp);
    renameSync(temp, dest);
  } catch (err) {
    discard(temp);
    throw err;
  }
}

function tempName(file: string): string {
  return `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
}

/** The permissions of a file that's there, else undefined (a new file gets the default). */
function modeOf(file: string): number | undefined {
  try {
    return statSync(file).mode & 0o777;
  } catch {
    return undefined;
  }
}

function discard(temp: string): void {
  try {
    unlinkSync(temp);
  } catch {
    // never made, or already gone
  }
}

/** Writes the value as 2-space indented JSON, atomically. */
export function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2), mode);
}

/** `writeJsonAtomic` that leaves the file's modification time as it was (a story's version is its files' newest time). */
export function writeJsonKeepingTime(file: string, value: unknown): void {
  const { atime, mtime } = statSync(file);
  writeJsonAtomic(file, value);
  utimesSync(file, atime, mtime);
}
