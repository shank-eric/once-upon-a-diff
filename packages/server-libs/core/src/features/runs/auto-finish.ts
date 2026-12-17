// Ends the one open registered run the transcript names, or an unregistered subagent's hook row; else a no-op, never a guess.
import path from 'node:path';
import { readSubagentMeta, runNameOf } from '@once-upon-a-diff/adapters/subagent-meta';
import { SID_RE } from '@once-upon-a-diff/terms/patterns';
import { runRegistry } from './registry.ts';
import { hookRowOf, whereOf } from './auto-beat.ts';

/** The launching session's id from a subagent transcript's path, or null when it is not laid out as Claude Code does. */
function sessionOf(transcript: string): string | null {
  const folder = path.dirname(transcript);
  return path.basename(folder) === 'subagents' ? path.basename(path.dirname(folder)) : null;
}

function sidOf(input: { transcript: string | null; session: string | null }): string | undefined {
  return [input.transcript ? sessionOf(input.transcript) : null, input.session]
    .map((session) => session?.slice(0, 8) ?? '')
    .find((one) => SID_RE.test(one));
}

/** A subagent's hook row (auto-beat.ts) ends with it too, whatever its description gave, even beside a registered run. */
function finishHookRow(
  home: string,
  input: { transcript: string | null; session: string | null },
  sid: string,
): string | undefined {
  const where = input.transcript ? whereOf(input.transcript, input.session) : null;
  const hook = where ? hookRowOf(home, where) : null;
  return hook ? runRegistry(home).autoFinish(sid, hook)?.name : undefined;
}

export function autoFinishRun(
  home: string,
  input: { transcript: string | null; session: string | null },
): string | null {
  const sid = sidOf(input);
  const name = input.transcript ? runNameOf(readSubagentMeta(input.transcript)) : null;
  if (!sid) {
    return null;
  }
  const ended = name ? runRegistry(home).autoFinish(sid, name)?.name : null;
  const hookEnded = finishHookRow(home, input, sid);
  return ended ?? hookEnded ?? null;
}
