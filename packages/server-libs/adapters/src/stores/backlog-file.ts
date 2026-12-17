/* Append-only, so a plain append takes no lock; only `replaceLog` (compact) rewrites it. Meaning: ADR-29 (How the backlog events fold). */
import { appendLogLine, readLogText } from './fs/jsonl.ts';

export const readBacklogFile: (file: string) => string = readLogText;

/** Appends one event as a line, stamped with the time (or `at`, a backfilled card's own). The file is the user's alone (0600). */
export function appendBacklogEvent(
  file: string,
  event: Record<string, unknown>,
  stamp: string = new Date().toISOString(),
): void {
  appendLogLine(file, { ...event, at: stamp });
}
