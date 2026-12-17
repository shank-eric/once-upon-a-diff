import path from 'node:path';
import { appendText } from '@once-upon-a-diff/adapters/stores/fs/files';

export type TimingExtra = Record<string, string | number | boolean | null | undefined>;

/** Adds one line to `<dir>/timings.jsonl`. Nothing happens, and nothing is thrown, when the folder can't be written. */
export function noteTiming(
  dir: string,
  entry: { command: string; ms: number } & TimingExtra,
  now: Date = new Date(),
): void {
  try {
    const { command, ms, ...extra } = entry;
    const line = { at: now.toISOString(), command, ms: Math.round(ms), ...extra };
    appendText(path.join(dir, 'timings.jsonl'), `${JSON.stringify(line)}\n`);
  } catch {
    /* the timing is a convenience, never a reason for a command to fail */
  }
}
