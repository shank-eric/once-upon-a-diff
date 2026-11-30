/**
 * The file Claude Code writes next to a subagent's transcript: `<projects>/<proj>/<session>/subagents/agent-<id>.jsonl` has
 * `agent-<id>.meta.json` beside it, with the Agent tool's `description` (the house form is `<name>: <task>`), `agentType` and,
 * on newer versions, the tool's `name`. Read to tell which registered run a subagent is: by `agent auto-finish` for a stopped one
 * and by the board's liveness check (claude-sessions/subagent-liveness.ts) for a running one.
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { AGENT_NAME_RE } from '@once-upon-a-diff/terms/patterns';

/** The house form of an Agent description: `<name>: <task>`. */
const DESCRIPTION_NAME = /^([a-z0-9][a-z0-9-]*):/;

export interface SubagentMeta {
  name: string | null;
  description: string | null;
  /** the Agent tool's `agentType` ("general-purpose", "Explore", …) */
  agentType: string | null;
  /** Claude Code marked the subagent done (`finished: true`); older versions never write it */
  finished: boolean;
}

const metaPath = (transcript: string): string =>
  `${transcript.slice(0, -'.jsonl'.length)}.meta.json`;

function parseMeta(text: string): SubagentMeta | null {
  try {
    const meta: unknown = JSON.parse(text);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      return null;
    }
    const field = (key: string) => {
      const value = (meta as Record<string, unknown>)[key];
      return typeof value === 'string' && value ? value : null;
    };
    return {
      name: field('name'),
      description: field('description'),
      agentType: field('agentType'),
      finished: (meta as Record<string, unknown>).finished === true,
    };
  } catch {
    return null;
  }
}

/** The meta file beside a subagent transcript (`…/agent-X.jsonl`), or null when there is none or it is not an object of text fields. */
export function readSubagentMeta(transcript: string): SubagentMeta | null {
  if (!transcript.endsWith('.jsonl')) {
    return null;
  }
  try {
    return parseMeta(readFileSync(metaPath(transcript), 'utf8'));
  } catch {
    return null;
  }
}

/** `readSubagentMeta` without blocking the loop. */
export async function readSubagentMetaAsync(transcript: string): Promise<SubagentMeta | null> {
  return (await readSubagentMetaChecked(transcript)).meta;
}

/** `readSubagentMetaAsync` that says when the read failed for a reason other than a missing file (EMFILE...), so a caller does not remember the null. */
export async function readSubagentMetaChecked(
  transcript: string,
): Promise<{ meta: SubagentMeta | null; failed: boolean }> {
  if (!transcript.endsWith('.jsonl')) {
    return { meta: null, failed: false };
  }
  try {
    return { meta: parseMeta(await readFile(metaPath(transcript), 'utf8')), failed: false };
  } catch (error) {
    return { meta: null, failed: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
  }
}

/** The run name a subagent's meta gives: the tool's `name`, else the description's `name:` prefix. Null when it gives neither. */
export function runNameOf(meta: Pick<SubagentMeta, 'name' | 'description'> | null): string | null {
  if (meta?.name && AGENT_NAME_RE.test(meta.name)) {
    return meta.name;
  }
  return meta?.description?.match(DESCRIPTION_NAME)?.[1] ?? null;
}

/** The name a subagent goes by, looser than `runNameOf`: the tool's `name`, else the description's `name:` prefix, whatever its letters. */
export function describedName(
  meta: Pick<SubagentMeta, 'name' | 'description'> | null,
): string | null {
  if (meta?.name) {
    return meta.name;
  }
  const prefix = meta?.description?.match(/^([^:\n]{1,60}):/)?.[1]?.trim();
  return prefix || null;
}
