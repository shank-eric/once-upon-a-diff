/*
 * Where one CLI run writes, and what it reads from its surroundings. The process (bin/once-upon.ts) has no context, so
 * output goes to stdout and stderr, and `cwdOf` and stdin are the process's own. `runCommand` (index.ts) sets one for a
 * call so a test reads the output, the working folder and stdin without spawning the CLI.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface RunContext {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  /** What stdin (file 0) holds. */
  stdin: string | undefined;
}

let current: RunContext | null = null;

/** Runs `body` with `context` as the run's; one run at a time (a run also sets process.env). */
export async function withRunContext<T>(context: RunContext, body: () => Promise<T>): Promise<T> {
  current = context;
  try {
    return await body();
  } finally {
    current = null;
  }
}

export const runContext = (): RunContext | null => current;

/** The run's working folder: the one `runCommand` was given, else the process's. */
/** A file's text for a flag: the run's stdin for file 0 when `runCommand` was given one, and a relative path against the run's folder. */
export const readText = (file: string | 0): string => {
  const stdin = current?.stdin;
  if (file === 0 && stdin !== undefined) {
    return stdin;
  }
  return readFileSync(file === 0 ? 0 : path.resolve(cwdOf(), file), 'utf8');
};

export const cwdOf = (): string => current?.cwd ?? process.cwd();
