/* Append-only, so a plain append takes no lock; only `replaceLog` (compact) rewrites it. Meaning: state/src/records/agents/events.ts. */
import { appendLogLine } from './fs/jsonl.ts';

/** Appends one event as a line (it carries its own time). The file is the user's alone (0600). */
export function appendAgentEvent(file: string, event: Record<string, unknown>): void {
  appendLogLine(file, event);
}
