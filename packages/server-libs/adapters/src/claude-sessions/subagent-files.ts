import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';

export interface Listing {
  at: number;
  files: { file: string; mtimeMs: number; birthMs: number }[];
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
export function metaMtimeOf(transcript: string): number {
  try {
    return statSync(`${transcript.slice(0, -'.jsonl'.length)}.meta.json`).mtimeMs;
  } catch {
    return -1;
  }
}
