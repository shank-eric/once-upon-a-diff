import path from 'node:path';
/*
 * Claude Code's own session registry (~/.claude/sessions, one <pid>.json per running session): which sessions are live, in
 * which folder, busy or idle, and on which tty. A session counts as live when its pid is running and (when ps can say) it
 * started when the file says it did.
 */
import { collapse } from '@once-upon-a-diff/terms/text';
import { pidAlive, run } from '../os.ts';
import { asyncReads, type AsyncReads } from '../stores/fs/files.ts';
import type { RegistryHealth } from './registry-health.ts';

export {
  registryNote,
  registryNotice,
  registryProblem,
  type RegistryHealth,
} from './registry-health.ts';

export interface LiveSession {
  pid: number;
  session: string;
  cwd: string;
  name: string | null;
  tty: string | null;
  /** Claude Code's registry status */
  status: 'busy' | 'idle' | string;
  /** when the registry last changed it (ms since the epoch) */
  statusAt: number | null;
  startedAt: number | null;
  /** Claude Code's session kind ("interactive" for one at a prompt), when the registry says */
  kind?: string | null;
}

interface Registry {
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

type Parsed = LiveSession & { procStart: string | null };

/** How long a file that does not parse waits before its one second read (a registry file caught mid-write). */
const REREAD_AFTER_MS = 50;

type Read = { parsed: unknown } | 'gone' | 'broken' | 'unreadable';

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
async function registryNames(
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
async function readAll(dir: string, names: string[], fs: AsyncReads): Promise<Map<string, Read>> {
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
function hasPidAndSession(reg: Registry): boolean {
  const pid = Number(reg.pid);
  return (
    Number.isInteger(pid) &&
    pid > 0 &&
    typeof reg.sessionId === 'string' &&
    typeof reg.cwd === 'string'
  );
}

/** One registry file's session, its fields kept only when they have the shape Claude Code writes. Call only when `hasPidAndSession`. */
function parsedSession(reg: Registry): Parsed {
  return {
    pid: Number(reg.pid),
    session: reg.sessionId as string,
    cwd: reg.cwd as string,
    name: typeof reg.name === 'string' && reg.name ? reg.name : null,
    tty: null,
    status: typeof reg.status === 'string' ? reg.status : 'idle',
    statusAt: typeof reg.statusUpdatedAt === 'number' ? reg.statusUpdatedAt : null,
    startedAt: typeof reg.startedAt === 'number' ? reg.startedAt : null,
    kind: typeof reg.kind === 'string' ? reg.kind : null,
    procStart: typeof reg.procStart === 'string' ? collapse(reg.procStart) : null,
  };
}

/** Reads every registry file, without asking whether the pid still runs. */
async function scan(
  dir: string,
  fs: AsyncReads = asyncReads,
): Promise<{ found: Parsed[]; health: RegistryHealth; undecided: number[] }> {
  const names = await registryNames(dir, fs);
  if (typeof names === 'string') {
    const health = { folder: names, seen: 0, skipped: 0, broken: 0, unreadable: 0 };
    return { found: [], undecided: [], health };
  }
  const reads = await readAll(dir, names, fs);
  const found: Parsed[] = [];
  // the pids of files the reader could not use, whose session may be live (the file name is the pid)
  const undecided: number[] = [];
  const pidOf = (name: string) => Number(name.replace(/\.json$/, ''));
  let seen = 0;
  let broken = 0;
  let unreadable = 0;
  for (const [name, read] of reads) {
    if (read === 'gone') {
      continue;
    }
    seen++;
    if (read === 'broken' || read === 'unreadable') {
      undecided.push(pidOf(name));
      broken += read === 'broken' ? 1 : 0;
      unreadable += read === 'unreadable' ? 1 : 0;
    } else if (read.parsed && typeof read.parsed === 'object') {
      // `null`, a number or a string is valid JSON but not a registry file: it drops only itself
      const reg = read.parsed as Registry;
      if (hasPidAndSession(reg)) {
        found.push(parsedSession(reg));
      } else {
        undecided.push(pidOf(name));
      }
    }
  }
  return {
    found,
    undecided,
    health: {
      folder: 'ok',
      seen,
      skipped: seen - broken - unreadable - found.length,
      broken,
      unreadable,
    },
  };
}

/** The registry folder's health, for doctor: no ps, no liveness check. */
export const registryHealth = async (dir: string): Promise<RegistryHealth> =>
  (await scan(dir)).health;

/** The registry's live sessions: files whose pid is running, with their ttys. */
export const liveSessions = async (
  dir: string,
  listProcesses: ListProcesses = psListing,
): Promise<LiveSession[]> => (await liveRegistry(dir, asyncReads, listProcesses)).sessions;

/** The `ps -o pid=,tty=,lstart=` text for these pids, or null when ps could not answer. A test passes a fake. */
export type ListProcesses = (pids: number[]) => Promise<string | null>;

const psListing: ListProcesses = (pids) =>
  run('ps', ['-o', 'pid=,tty=,lstart=', '-p', pids.join(',')], 4000, {
    ...process.env,
    TZ: 'UTC',
    LC_ALL: 'C',
  });

/**
 * The live sessions with what the reader could and could not use of the registry. `unknown` counts the files it could not use
 * (unreadable, half-written even on the second read, or of a shape it does not know) whose pid runs: a session may be live
 * there that is not in `sessions`, so a caller must not treat a session missing from the list as gone while it is above 0.
 */
export async function liveRegistry(
  dir: string,
  fs: AsyncReads = asyncReads,
  listProcesses: ListProcesses = psListing,
): Promise<{ sessions: LiveSession[]; health: RegistryHealth; unknown: number }> {
  const { found, health, undecided } = await scan(dir, fs);
  const unknown = undecided.filter(pidAlive).length;
  if (!found.length) {
    return { sessions: [], health, unknown };
  }
  // ps in UTC with a fixed locale answers the pid's tty and start time in the registry's procStart form; no ps (or a
  // pid it doesn't list) falls back to a plain liveness check
  const listing = await listProcesses(found.map((live) => live.pid));
  const rows = new Map<number, { tty: string; start: string }>();
  for (const line of (listing || '').split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (match) {
      rows.set(Number(match[1]), { tty: match[2], start: collapse(match[3]) });
    }
  }
  // readdir answers in file-name order, which is string order of the pids ("10001.json" before "9998.json"), so a card's
  // sessions, the cards of lone sessions and the order of the board's lookups flipped with whatever pids the machine handed
  // out. Oldest session first, then lowest pid, is the same on every poll.
  found.sort(
    (first, second) =>
      (first.startedAt ?? Infinity) - (second.startedAt ?? Infinity) || first.pid - second.pid,
  );
  const sessions = found
    .filter((live) => {
      const row = rows.get(live.pid);
      if (row) {
        return !live.procStart || live.procStart === row.start;
      }
      if (listing !== null) {
        return false;
      }
      return pidAlive(live.pid);
    })
    .map(({ procStart: _procStart, ...live }) => ({
      ...live,
      tty: rows.get(live.pid)?.tty.replace(/^\?+$/, '') || null,
    }));
  return { sessions, health, unknown };
}
