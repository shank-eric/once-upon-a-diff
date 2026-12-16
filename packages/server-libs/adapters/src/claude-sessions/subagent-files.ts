import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export interface Listing {
  at: number;
  files: { file: string; mtimeMs: number; birthMs: number; statMs: number }[];
}

/** One subagent of a session, from its transcript and meta. */
export interface SubagentFile {
  /** the transcript's name without `.jsonl`: `agent-<id>` */
  id: string;
  /** the meta's description, else null */
  description: string | null;
  /** the Agent tool's `name`, else the description's `<name>:` prefix (whatever its letters), else null */
  name: string | null;
  agentType: string | null;
  state: 'running' | 'done';
  /** when the transcript was created (its last write when the file system has no creation time) */
  startedMs: number;
  /** its last write, once it is done */
  endedMs: number | null;
}

/** A file's last write and creation (ms; the creation falls back to the last write), or null when it cannot be read or says nothing usable. */
export async function statOf(file: string): Promise<{ mtimeMs: number; birthMs: number } | null> {
  try {
    const { mtimeMs, birthtimeMs } = await stat(file);
    if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
      return null;
    }
    return {
      mtimeMs,
      birthMs: Number.isFinite(birthtimeMs) && birthtimeMs > 0 ? birthtimeMs : mtimeMs,
    };
  } catch {
    return null;
  }
}

/** A file's last write (ms), or null when it cannot be read or says nothing usable. */
export async function mtimeOf(file: string): Promise<number | null> {
  return (await statOf(file))?.mtimeMs ?? null;
}

/** The mtime of the meta file beside a transcript, -1 when it is missing. */
export async function metaMtimeOf(transcript: string): Promise<number> {
  return (await mtimeOf(`${transcript.slice(0, -'.jsonl'.length)}.meta.json`)) ?? -1;
}

/** A transcript not written for this long is settled: a relisting stats it only every SETTLED_RECHECK_MS and skips its meta. */
const SETTLED_MS = 3600000;

/** A settled transcript is stat'd again after this long, so a resumed subagent shows within a minute of its next write. */
const SETTLED_RECHECK_MS = 60000;

/** At most this many stats in flight at once. */
const STAT_BATCH = 32;

/** Whether a transcript last written at `mtimeMs` is settled, and is the one a known entry was read at `knownAtMs`. */
export const settledAt = (knownAtMs: number, mtimeMs: number, nowMs: number): boolean =>
  knownAtMs === mtimeMs && nowMs - mtimeMs > SETTLED_MS;

/** The transcripts of a folder with their stats, a settled one of `before` kept as it was until it is SETTLED_RECHECK_MS old. */
export async function statFolder(
  folder: string,
  before: Listing['files'],
  nowMs: number,
): Promise<Listing['files']> {
  const known = new Map(before.map((one) => [one.file, one]));
  const names = (await readdir(folder)).filter((entry) => entry.endsWith('.jsonl'));
  const files: Listing['files'] = [];
  for (let from = 0; from < names.length; from += STAT_BATCH) {
    const found = await Promise.all(
      names.slice(from, from + STAT_BATCH).map(async (entry) => {
        const file = path.join(folder, entry);
        const kept = known.get(file);
        if (
          kept &&
          settledAt(kept.mtimeMs, kept.mtimeMs, nowMs) &&
          nowMs - kept.statMs < SETTLED_RECHECK_MS
        ) {
          return kept;
        }
        const stats = await statOf(file);
        return stats && { file, ...stats, statMs: nowMs };
      }),
    );
    files.push(...found.filter((one) => one !== null));
  }
  return files;
}

/** The `subagents` folder of the session whose id starts with `sid`, in whichever project folder has it; null when none. */
export async function findSubagentsFolder(
  projectsDir: string,
  sid: string,
): Promise<string | null> {
  let projects: string[] = [];
  try {
    projects = await readdir(projectsDir);
  } catch {
    // no projects folder: nothing to find
  }
  for (const project of projects) {
    let sessions: string[];
    try {
      sessions = await readdir(path.join(projectsDir, project));
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (session.startsWith(sid)) {
        const subagents = path.join(projectsDir, project, session, 'subagents');
        if ((await mtimeOf(subagents)) !== null) {
          return subagents;
        }
      }
    }
  }
  return null;
}
