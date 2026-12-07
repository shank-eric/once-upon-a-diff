/*
 * Claude Code's session registry read for one process or session (`<sessionsDir>/<pid>.json`): the running process an entry
 * names, the one above a given pid, and what an entry says now. An entry counts only while its pid is running and (when ps can
 * say) started when the entry says (a crashed session leaves its file, and its pid can be reused).
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { collapse } from '@once-upon-a-diff/terms/text';
import { startOf, pidAlive, parentPidOf } from '../os.ts';
import { readJson } from '../stores/fs/json-file.ts';

/** A Claude Code process as its registry entry names it: what `processRunning` asks about. */
export type SessionProcess = { pid: number; procStart: unknown };

/** Is the registry file's process the one that wrote it? Its pid is running, and (when ps can say) started when procStart says. */
function sameProcess(pid: number, procStart: unknown): boolean {
  if (!pidAlive(pid)) {
    return false;
  }
  if (typeof procStart !== 'string' || !procStart) {
    return true;
  }
  const start = startOf(pid);
  return !start || start === collapse(procStart); // a reused pid started at another time
}

/** The running process whose registry entry names this session id now, or null (no entry, a stale one, a half-written one). */
export function sessionProcess(dir: string, session: string): SessionProcess | null {
  if (!existsSync(dir)) {
    return null;
  }
  for (const name of readdirSync(dir).filter((file) => /^\d+\.json$/.test(file))) {
    // a half-written entry reads as null
    const entry = readJson<{ sessionId?: unknown; pid?: unknown; procStart?: unknown }>(
      path.join(dir, name),
    );
    if (
      entry &&
      entry.sessionId === session &&
      Number.isInteger(entry.pid) &&
      sameProcess(entry.pid as number, entry.procStart)
    ) {
      return { pid: entry.pid as number, procStart: entry.procStart };
    }
  }
  return null;
}

/** How far up the process tree `ownProcess` looks: node, fnm, a shell, claude, with room for wrappers. */
const MAX_ANCESTORS = 12;

/**
 * The Claude Code process that is this process's ancestor: walking up from `fromPid` (a wait passes its parent), the first
 * pid with a running registry entry. Null when none is found (not run from a Claude session).
 */
export function ownProcess(
  dir: string,
  fromPid: number,
  parentOf: (pid: number) => number | null = parentPidOf,
): SessionProcess | null {
  let pid: number | null = fromPid;
  for (let step = 0; pid && step < MAX_ANCESTORS; step++) {
    const entry = readJson<{ pid?: unknown; procStart?: unknown }>(path.join(dir, `${pid}.json`));
    if (entry && entry.pid === pid && sameProcess(pid, entry.procStart)) {
      return { pid, procStart: entry.procStart };
    }
    pid = parentOf(pid);
  }
  return null;
}

/** What Claude Code's registry entry for this process says now (status, when it last changed), or null: no entry, torn, another process's. */
export function sessionStatus(
  dir: string,
  proc: SessionProcess,
): { status: string; statusUpdatedAt: number } | null {
  const entry = readJson<{
    pid?: unknown;
    procStart?: unknown;
    status?: unknown;
    statusUpdatedAt?: unknown;
  }>(path.join(dir, `${proc.pid}.json`));
  const sameEntry = !!entry && entry.pid === proc.pid && entry.procStart === proc.procStart;
  if (!sameEntry || typeof entry.status !== 'string' || typeof entry.statusUpdatedAt !== 'number') {
    return null;
  }
  return { status: entry.status, statusUpdatedAt: entry.statusUpdatedAt };
}

/**
 * Is this process still the one the registry named? Never cached. A look is only whether the pid exists (cheap, no
 * program run); `confirm` also checks the pid wasn't reused, by its start time (one ps).
 */
export const processRunning = (proc: SessionProcess, confirm = false): boolean =>
  confirm ? sameProcess(proc.pid, proc.procStart) : pidAlive(proc.pid);
