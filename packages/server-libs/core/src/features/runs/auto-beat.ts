// The line goes in the progress file only, never a `beat` event, so a registered run's milestone is never overwritten.
// An unregistered subagent gets a hook row (no card, none minted) that the board leaves out.
import path from 'node:path';
import {
  readSubagentMeta,
  runNameOf,
  type SubagentMeta,
} from '@once-upon-a-diff/adapters/subagent-meta';
import { runIsOpen, HOOK_ROW_BY } from '@once-upon-a-diff/state/records/agents/events';
import { AGENT_NAME_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { hookRegistry } from './registry.ts';

/** Longest slug a hook row's name takes from the description, so the name with its `-id6` fits RUN_NAME_MAX (40). */
const SLUG_MAX = 32;
/** The note's length: one row of the iTerm line and the board's. */
const NOTE_MAX = 80;

export interface Where {
  sid: string;
  agentId: string;
}

/** The launching session (first 8) and the subagent's id from `<session>/subagents/agent-<id>.jsonl`, or null when it is not laid out that way. */
export function whereOf(transcript: string, session: string | null): Where | null {
  const folder = path.dirname(transcript);
  const agentId = path.basename(transcript).match(/^agent-([\w-]+)\.jsonl$/)?.[1];
  const sid = [path.basename(path.dirname(folder)), session ?? '']
    .map((one) => one.slice(0, 8))
    .find((one) => SID_RE.test(one));
  return agentId && sid && path.basename(folder) === 'subagents' ? { sid, agentId } : null;
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');

/** The name a hook row of this subagent gets: its description (else its type) as a slug, then the start of its id. */
export function hookRowName(
  agentId: string,
  meta: Pick<SubagentMeta, 'description' | 'agentType'> | null,
  agentType: string | null,
): string {
  const base = slug(meta?.description ?? meta?.agentType ?? agentType ?? '') || 'subagent';
  return `${base}-${agentId.slice(0, 6)}`;
}

/** What a tool call says, in a few words and never its command or contents: a Bash description, a file's name, a pattern, a host, else the tool's name. */
export function noteOf(tool: string | null, detail: string | null): string {
  return (detail?.trim() || tool || 'working').replace(/\s+/g, ' ').slice(0, NOTE_MAX);
}

/** The run name to write under: the registered open run of the launching session the meta names, else the hook row's name. */
function nameFor(
  home: string,
  where: Where,
  transcript: string,
  agentType: string | null,
): { name: string; hook: boolean; step: string | null } {
  const registry = hookRegistry(home);
  const meta = readSubagentMeta(transcript);
  const named = runNameOf(meta);
  const open = registry.agents().filter((one) => one.sid === where.sid && runIsOpen(one));
  const run =
    open.find((one) => one.name === named && !one.hookRow) ??
    open.find((one) => isHookRowOf(one, where));
  if (run) {
    return { name: run.name, hook: !!run.hookRow, step: run.beat?.step ?? null };
  }
  return { name: hookRowName(where.agentId, meta, agentType), hook: true, step: null };
}

export interface AutoBeatInput {
  transcript: string | null;
  session: string | null;
  agentType?: string | null;
  /** the Claude process the hook runs under, recorded on a new hook row so a dead session's row is swept */
  claudePid?: number | null;
  /** the tool that just ran, and a few words on it; with no tool this only opens the hook row (SubagentStart) */
  tool?: string | null;
  detail?: string | null;
}

const taskOf = (meta: SubagentMeta | null, agentType: string | null | undefined): string =>
  meta?.description ?? meta?.agentType ?? agentType ?? 'subagent';

const isOpenRow = (one: LedgerAgent, row: { sid: string; name: string }): boolean =>
  one.sid === row.sid && one.name === row.name && runIsOpen(one);

function openHookRow(
  registry: ReturnType<typeof hookRegistry>,
  input: AutoBeatInput,
  meta: SubagentMeta | null,
  row: { sid: string; name: string },
): void {
  const existing = registry.agents().some((one) => isOpenRow(one, row));
  // SubagentStart with no meta yet: the first PostToolUse decides (the run may be registered under a name the meta will give)
  const undecided = !input.tool && !meta;
  if (existing || undecided || !AGENT_NAME_RE.test(row.name)) {
    return;
  }
  registry.start({
    name: row.name,
    sid: row.sid,
    session: input.session,
    kind: 'helper',
    standing: false,
    task: taskOf(meta, input.agentType),
    by: HOOK_ROW_BY,
    claudePid: input.claudePid ?? null,
  });
}

export function autoBeat(home: string, input: AutoBeatInput): string | null {
  const where = input.transcript ? whereOf(input.transcript, input.session) : null;
  if (!input.transcript || !where) {
    return null;
  }
  const found = nameFor(home, where, input.transcript, input.agentType ?? null);
  const registry = hookRegistry(home);
  openHookRow(registry, input, readSubagentMeta(input.transcript), {
    sid: where.sid,
    name: found.name,
  });
  if (input.tool) {
    const step = /^\w+$/.test(found.step ?? '') ? (found.step as string) : 'working';
    registry.progressNote(found.name, step, noteOf(input.tool, input.detail ?? null));
  }
  return found.name;
}

/** Whether this run is the hook row of the subagent `where` names: its sid, and the start of the subagent's id at the end of its name. */
function isHookRowOf(
  one: { sid?: string | null; hookRow?: boolean; name: string },
  where: Where,
): boolean {
  return (
    !!one.hookRow && one.sid === where.sid && one.name.endsWith(`-${where.agentId.slice(0, 6)}`)
  );
}

/** The open hook row of a subagent (by the start of its id at the end of the name), or null when it has none. */
export function hookRowOf(home: string, where: Where): string | null {
  return (
    hookRegistry(home)
      .agents()
      .find((one) => runIsOpen(one) && isHookRowOf(one, where))?.name ?? null
  );
}
