/** The log lines the registry mirrors its events into, from the board settings. */
import { appendLine } from '@once-upon-a-diff/adapters/stores/fs/lines';
import { beatLine, ledgerLine, type AgentEvent } from '../events.ts';
import type { LedgerAgent } from '../ledger.ts';
import type { Mirror } from './types.ts';

/** The events that are no ledger line: a beat goes to the progress file, and a branch or card move or an ack tells nothing a run did. */
const NOT_LEDGER_LINES: ReadonlySet<string> = new Set(['beat', 'branch', 'card', 'ack', 'left']);

/** Writes the event's ledger and progress lines. A mirror that fails never fails the write: the event is already in the log. */
export function mirrorEvent(
  mirror: Mirror,
  event: AgentEvent,
  agent: LedgerAgent | undefined,
): void {
  try {
    // an editor is not an agent: a `[running]` line that never closes would read as a running agent in the ledger
    // (a branch or card move or an ack is not a line either: the ledger tells what a run did, and a move is not one of those)
    if (agent && mirror.ledger && !NOT_LEDGER_LINES.has(event.op) && agent.kind !== 'editor') {
      appendLine(mirror.ledger, ledgerLine(event, agent));
    }
    if (mirror.progress && event.op === 'beat') {
      appendLine(mirror.progress, beatLine(event));
    }
  } catch {
    // the event is written: a view that can't be is not worth failing for
  }
}
