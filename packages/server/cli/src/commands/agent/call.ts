import { runRegistry } from '@once-upon-a-diff/core/features/runs/service';
import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { err } from '../../output.ts';
import type { CliOpts } from '../../types.ts';

export const text = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;

/** One call of `agent VERB`: what every verb reads, with the name and words a self run has already resolved. */
export interface Call {
  home: string;
  opts: CliOpts;
  registry: ReturnType<typeof runRegistry>;
  /** the caller already wrote the progress line (the caller echoes the progress line itself): the event is all this call adds */
  mirror: 'none' | 'both';
  warn: (line: string) => void;
  sid: string | null;
  run: string | null;
  /** a subagent's own session breaks a tie between two sessions' open runs of one name (its sid is unknown to it otherwise) */
  prefer: string | null;
  who: string | null;
  name: string;
  words: string[];
}

export type Verb = (call: Call) => unknown;

export function newCall(
  home: string,
  opts: CliOpts,
  first: string | undefined,
  rest: string[],
): Call {
  const mirror = opts['no-mirror'] ? 'none' : 'both';
  return {
    home,
    opts,
    registry: runRegistry(home, mirror),
    mirror,
    warn: (line) => err(line + '\n'),
    sid: text(opts.sid),
    run: text(opts.run),
    prefer: ownSession()?.slice(0, 8) ?? null,
    who: text(opts.by),
    name: first ?? '',
    words: rest,
  };
}
