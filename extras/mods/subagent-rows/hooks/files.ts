/**
 * The file half of the subagent-rows mod's model lookup: reads Claude Code's own subagent meta and transcript
 * files through the mod API (the pure half is models.ts). Any failure means "" and the caller falls back.
 */
import { slug } from './rows.ts';
import type { RowProps } from './rows.ts';
import { firstAssistantModel, firstTimestamp, matchMetas, pickMeta, shortModel } from './models.ts';
import type { AgentMeta } from './models.ts';

export type Maybe<T> = T | Promise<T>;

/** The part of the mod API this file uses (structural, so the file needs no `claude-code` types). */
export interface Mod$ {
  fs: { read(path: string): Maybe<unknown>; list(path: string): Maybe<unknown> };
  env: { get(name: string): Maybe<string | undefined> };
  clock: { now(): Maybe<number> };
  session: { id(): Maybe<string | undefined> };
  agent: { list(): Maybe<RowProps[]> };
  ui: { resolve(event: unknown): Record<string, unknown> };
  /** Assumed name of the mod API's log; a missing one only skips the one-time debug line. */
  log: { debug(message: string): Maybe<void> };
}

export const tryOr = async <T>(fallback: T, run: () => Maybe<T>): Promise<T> => {
  try {
    return await run();
  } catch {
    return fallback;
  }
};

export const readText = ($: Mod$, path: string): Promise<string> =>
  tryOr('', async () => String(await $.fs.read(path)));

const META_SUFFIX = '.meta.json';

/** The session's subagent folder: ~/.claude/projects/<cwd, non-alphanumerics as "-">/<session id>/subagents, or "". */
async function subagentDir($: Mod$): Promise<string> {
  const home = await tryOr('', async () => (await $.env.get('HOME')) ?? '');
  const cwd = await tryOr('', async () => (await $.env.get('PWD')) ?? '');
  const session = String((await tryOr('', async () => (await $.session.id()) ?? '')) || '');
  if (!home || !cwd || !session) {
    return '';
  }
  return `${home}/.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${session}/subagents`;
}

/** The names (and mtimes) in the folder, [] when the engine cannot list. */
async function listing($: Mod$, dir: string): Promise<{ name: string; mtime?: number }[]> {
  const entries = await tryOr<unknown[]>([], async () => {
    const found = await $.fs.list(dir);
    return Array.isArray(found) ? found : [];
  });
  return entries.flatMap((entry) => {
    const item = (typeof entry === 'string' ? { name: entry } : entry) as {
      name?: unknown;
      mtime?: unknown;
    };
    return typeof item.name === 'string'
      ? [{ name: item.name, mtime: typeof item.mtime === 'number' ? item.mtime : undefined }]
      : [];
  });
}

async function readMeta(
  $: Mod$,
  dir: string,
  id: string,
  mtime?: number,
): Promise<AgentMeta | null> {
  const text = await readText($, `${dir}/agent-${id}${META_SUFFIX}`);
  return tryOr<AgentMeta | null>(null, () => ({ ...JSON.parse(text), mtime }));
}

const idOf = (name: string): string => name.slice('agent-'.length, -META_SUFFIX.length);

/** The metas for the ids (an id whose file cannot be read is skipped). */
async function readMetas(
  $: Mod$,
  dir: string,
  ids: { id: string; mtime?: number }[],
): Promise<(AgentMeta & { id: string })[]> {
  const metas: (AgentMeta & { id: string })[] = [];
  for (const found of ids) {
    const meta = await readMeta($, dir, found.id, found.mtime);
    if (meta) {
      metas.push({ ...meta, id: found.id });
    }
  }
  return metas;
}

/** The row's meta: the file its id names, else (no id, or no such file) the best match from the folder listing. */
async function metaOf(
  $: Mod$,
  dir: string,
  direct: string,
  props: RowProps,
): Promise<(AgentMeta & { id: string }) | null> {
  if (direct) {
    const named = await readMetas($, dir, [{ id: direct }]);
    if (named[0]) {
      return named[0];
    }
  }
  const metas = await readMetas(
    $,
    dir,
    (await listing($, dir))
      .filter((entry) => entry.name.endsWith(META_SUFFIX))
      .map((entry) => ({ id: idOf(entry.name), mtime: entry.mtime })),
  );
  const matches = matchMetas(metas, props) as (AgentMeta & { id: string })[];
  if (matches.length > 1 && typeof props.startTime === 'number') {
    for (const meta of matches) {
      meta.startedAt = firstTimestamp(await readText($, `${dir}/agent-${meta.id}.jsonl`));
    }
  }
  return pickMeta(matches, props) as (AgentMeta & { id: string }) | null;
}

/** The id a row names (agent- prefix dropped, or ""), and its cache key: that id, else its description and start. */
function rowKey(dir: string, props: RowProps & Record<string, unknown>) {
  const rowId = props.agentId ?? props.id;
  const direct = typeof rowId === 'string' && rowId ? rowId.replace(/^agent-/, '') : '';
  const own = `${slug(props.description ?? props.name ?? '')}@${props.startTime ?? ''}`;
  return { direct, key: `${dir}|${direct || own}` };
}

/**
 * The row's model from Claude Code's own subagent files: the first assistant message.model in the transcript,
 * else the meta file's model, each in short form; "" when no meta matches. Never meta.pickedEffortModel.
 * A model read from a transcript is kept in `cache` (key: the row's id, else its description and start), so a
 * re-render does not list the folder and re-read a multi-MB transcript.
 */
export async function modelFromFiles(
  $: Mod$,
  props: RowProps & Record<string, unknown>,
  cache: Map<string, string>,
): Promise<string> {
  const dir = await subagentDir($);
  if (!dir) {
    return '';
  }
  const { direct, key } = rowKey(dir, props);
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }
  const picked = await metaOf($, dir, direct, props);
  if (!picked) {
    return '';
  }
  const fromTranscript = firstAssistantModel(await readText($, `${dir}/agent-${picked.id}.jsonl`));
  if (fromTranscript) {
    cache.set(key, shortModel(fromTranscript));
  }
  return shortModel(fromTranscript || picked.model);
}

/** Once per process: which props the AgentRow carries and whether the folder can be listed, so a first live run says whether the id prop and the listing work. */
export async function logProbeOnce($: Mod$, props: Record<string, unknown>): Promise<void> {
  const listable = await tryOr(false, async () => Array.isArray(await $.fs.list('.')));
  await tryOr(undefined, () =>
    $.log.debug(
      `subagent-rows: AgentRow props [${Object.keys(props).join(', ')}]; fs list ${listable ? 'works' : 'missing'}`,
    ),
  );
}
