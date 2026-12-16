import { monthOf } from '@once-upon-a-diff/adapters/stores/fs/archive';
import { jsonLines } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { foldBacklogEvents } from '@once-upon-a-diff/state/queues/backlog/index';
import { foldAgentEvents, parseAgentEvents } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';

export const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(2)} MB`;

/** The whole lines of a log's text. */
export const linesOf = (whole: string) => whole.split('\n').slice(0, -1);
export const textOf = (lines: string[]) => lines.map((line) => line + '\n').join('');

/** The archive rows of the lines, by the month of each line's own time (a line with no readable time goes to the month of `fallback`). */
export function archiveRows(lines: string[], fallback: Date): { month: string; line: string }[] {
  return lines.map((line) => {
    let time: string | undefined;
    try {
      time = (JSON.parse(line) as { at?: string }).at;
    } catch {
      time = undefined;
    }
    return { month: monthOf(time) ?? fallback.toISOString().slice(0, 7), line };
  });
}

/** What the fold tells of each run that stays, apart from the runs an id had before its latest (they may have gone to the archive). */
export function agentsDiffer(before: string[], after: string[]): boolean {
  const same = (one: LedgerAgent) => JSON.stringify({ ...one, earlier: undefined });
  const old = new Map(
    foldAgentEvents(parseAgentEvents(before.join('\n'))).map(
      (one) => [agentKey(one), same(one)] as const,
    ),
  );
  return foldAgentEvents(parseAgentEvents(after.join('\n'))).some(
    (one) => old.get(agentKey(one)) !== same(one),
  );
}

/** Whether a card that stays folds differently once the lines have gone. */
export function cardsDiffer(before: string[], after: string[]): boolean {
  const fold = (lines: string[]) =>
    foldBacklogEvents(
      jsonLines(lines.join('\n')).flatMap((value) => readBacklogEvent(value) ?? []),
    );
  const old = new Map(fold(before).map((one) => [one.id, JSON.stringify(one)] as const));
  return fold(after).some((one) => old.get(one.id) !== JSON.stringify(one));
}

/** One log's report line: its size change and where the old log is kept. */
export function sizeLine(
  name: string,
  done: { before: number; after: number; kept?: string },
  archived: number,
): string {
  const archive = archived ? `, ${archived} lines archived` : '';
  const kept = done.kept ? `, the old log is kept at ${done.kept}` : '';
  return `${name} ${megabytes(done.before)} -> ${megabytes(done.after)}${archive}${kept}`;
}
