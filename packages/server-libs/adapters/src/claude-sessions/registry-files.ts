/** Claude Code's session registry files: listed, read (twice when one is mid-write) and checked for the fields a session is found by. */
import path from 'node:path';
import type { AsyncReads } from '../stores/fs/files.ts';

export interface Registry {
  pid?: unknown;
  sessionId?: unknown;
  cwd?: unknown;
  name?: unknown;
  status?: unknown;
  statusUpdatedAt?: unknown;
  startedAt?: unknown;
  procStart?: unknown;
  kind?: unknown;
}

/** How long a file that does not parse waits before its one second read (a registry file caught mid-write). */
const REREAD_AFTER_MS = 50;

export type Read = { parsed: unknown } | 'gone' | 'broken' | 'unreadable';

async function readOne(file: string, reads: AsyncReads): Promise<Read> {
  let text: string;
  try {
    text = await reads.readFile(file);
  } catch (err) {
    // a session that ended between the listing and the read is not a file at all
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unreadable';
  }
  try {
    return { parsed: JSON.parse(text) };
  } catch {
    return 'broken';
  }
}

/** The registry file names in the folder, or how the folder could not be listed. */
export async function registryNames(
  dir: string,
  reads: AsyncReads,
): Promise<string[] | 'missing' | 'unreadable'> {
  try {
    return (await reads.readdir(dir)).filter((name) => /^\d+\.json$/.test(name));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

/** Reads each file; one that does not parse may be mid-write, so it gets one more read after a short pause, off the event loop. */
export async function readAll(
  dir: string,
  names: string[],
  fs: AsyncReads,
): Promise<Map<string, Read>> {
  const reads = new Map<string, Read>(
    await Promise.all(
      names.map(async (name): Promise<[string, Read]> => [
        name,
        await readOne(path.join(dir, name), fs),
      ]),
    ),
  );
  const again = names.filter((name) => reads.get(name) === 'broken');
  if (again.length) {
    await new Promise((resolve) => setTimeout(resolve, REREAD_AFTER_MS));
    for (const name of again) {
      reads.set(name, await readOne(path.join(dir, name), fs));
    }
  }
  return reads;
}

/** Whether a registry file names a pid and a session: the two things a session is found by. */
export function hasPidAndSession(reg: Registry): boolean {
  const pid = Number(reg.pid);
  return (
    Number.isInteger(pid) &&
    pid > 0 &&
    typeof reg.sessionId === 'string' &&
    typeof reg.cwd === 'string'
  );
}
