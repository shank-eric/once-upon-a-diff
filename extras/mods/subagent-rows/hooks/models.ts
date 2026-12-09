/**
 * The pure half of the model lookup: Claude Code's subagent meta and transcript text in, a model name out.
 * register.ts reads the files; no I/O and no imports besides rows.ts's slug.
 */
import { slug } from './rows.ts';
import type { RowProps } from './rows.ts';

/** What Claude Code writes beside a subagent's transcript (agent-<id>.meta.json), plus the file's mtime when the listing gave one. */
export interface AgentMeta {
  description?: string;
  name?: string;
  model?: string;
  finished?: boolean;
  mtime?: number;
  /** The transcript's first timestamp (ms), when register.ts read it to tell reused descriptions apart. */
  startedAt?: number;
}

const FAMILIES = ['opus', 'sonnet', 'haiku'];

/** A short model name: an alias ("sonnet") as is, a full id ("claude-opus-5-5") as its family ("opus"), anything else raw. */
export function shortModel(id: string | undefined): string {
  const text = (id ?? '').trim();
  const family = /^claude-([a-z]+)-\d/.exec(text)?.[1];
  return family && FAMILIES.includes(family) ? family : text;
}

/** The first assistant line's message.model in a subagent transcript's text, or "" (the model never changes per agent). */
export function firstAssistantModel(jsonlText: string): string {
  for (const line of jsonlText.split('\n')) {
    if (!line.includes('"assistant"')) {
      continue;
    }
    try {
      const entry = JSON.parse(line) as { type?: string; message?: { model?: unknown } };
      if (entry.type === 'assistant' && typeof entry.message?.model === 'string') {
        return entry.message.model;
      }
    } catch {
      // a partial last line: skip it
    }
  }
  return '';
}

/** The first "timestamp" in a transcript's text, in ms, or undefined. */
export function firstTimestamp(jsonlText: string): number | undefined {
  for (const line of jsonlText.split('\n')) {
    const found = /"timestamp":\s*"([^"]+)"/.exec(line);
    const time = found ? Date.parse(found[1]) : Number.NaN;
    if (!Number.isNaN(time)) {
      return time;
    }
  }
  return undefined;
}

/** Whether a meta belongs to a row: its description, its name or the `<name>: ` prefix of its description is the row's name or description (slugged). */
function isMatch(meta: AgentMeta, wanted: string[]): boolean {
  const description = meta.description ?? '';
  const prefix = description.includes(': ') ? description.split(': ')[0] : '';
  return [description, meta.name ?? '', prefix].some((text) => text && wanted.includes(slug(text)));
}

/** Every meta that matches the row (see isMatch). */
export function matchMetas(metas: AgentMeta[], row: RowProps): AgentMeta[] {
  const wanted = [row.name, row.description].map((text) => slug(text ?? '')).filter(Boolean);
  return metas.filter((meta) => isMatch(meta, wanted));
}

/** How far a meta's transcript start is from the row's start (infinite when either is unknown). */
function gapOf(meta: AgentMeta, row: RowProps): number {
  return typeof row.startTime === 'number' && typeof meta.startedAt === 'number'
    ? Math.abs(meta.startedAt - row.startTime)
    : Number.POSITIVE_INFINITY;
}

/** Whether `meta` beats `best`: nearer the row's start, else (a tie) not older by mtime. */
function isBetter(meta: AgentMeta, best: AgentMeta, row: RowProps): boolean {
  const [gap, bestGap] = [gapOf(meta, row), gapOf(best, row)];
  return gap < bestGap || (gap === bestGap && (meta.mtime ?? 0) >= (best.mtime ?? 0));
}

/**
 * The meta file for a row. Several (a reused description): a running row prefers an unfinished one; then the
 * one whose startedAt is nearest the row's startTime (holds without mtimes and for finished rows); then the
 * newest by mtime (a later list entry wins a tie).
 */
export function pickMeta(metas: AgentMeta[], row: RowProps): AgentMeta | null {
  let matches = matchMetas(metas, row);
  if ((row.status ?? 'running') === 'running' && matches.some((meta) => !meta.finished)) {
    matches = matches.filter((meta) => !meta.finished);
  }
  return matches.reduce<AgentMeta | null>(
    (best, meta) => (best && !isBetter(meta, best, row) ? best : meta),
    null,
  );
}
