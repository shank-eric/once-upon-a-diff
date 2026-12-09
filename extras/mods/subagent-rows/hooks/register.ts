/**
 * The glue of the subagent-rows mod: reads Once Upon's two files through the mod API and hands the text to
 * rows.ts. Every Claude Code mod API used here is named in one place, so a live check fixes one line:
 *   - `ui.render` on `AgentRow` (props name, description, label, status, startTime, tokenCount, columns; `body` replaces the row text)
 *   - `ui.render` on `AbovePrompt` (props bodyColumns; a returned element draws in the band)
 *   - `$.fs.list(dir)` (optional: names or {name, mtime}; without it only an id prop on the row finds its meta file)
 *   - `$.session.id()`, `$.env.get(name)`, `$.fs.read(path)`, `$.clock.now()`, `$.agent.list()`, `$.ui.resolve(e)`
 * Any failure (no config, a file that cannot be read, an API that is missing) means no row from us: the
 * default row shows and nothing breaks.
 */
import {
  formatBeatRow,
  formatPlainRow,
  formatWaitingLine,
  isListed,
  modelOf,
  newestBeatFor,
  parseBeats,
  WAITING_COLOR,
  waitingAgents,
} from './rows.ts';
import type { RowProps } from './rows.ts';
import { logProbeOnce, modelFromFiles, readText, tryOr } from './files.ts';
import type { Mod$ } from './files.ts';
export type { Mod$ } from './files.ts';

interface RenderEvent {
  props?: Record<string, unknown>;
}
type Handler = ($: Mod$, e: RenderEvent, next: (e: RenderEvent) => unknown) => Promise<unknown>;
export type On = (event: 'ui.render', filter: { component: string }, handler: Handler) => void;

/** The width the waiting band gives its lines when the engine does not say, and what it keeps free for its own `[-]` control. */
const BAND_WIDTH = 100;
const BAND_RESERVE = 3;

/** The two files Once Upon's config.json names (a leading ~/ expanded), from <ONCE_UPON_HOME or ~/.once-upon>/config.json. */
async function filesOf($: Mod$): Promise<{ progress: string; ledger: string }> {
  const home = await tryOr('', async () => (await $.env.get('HOME')) ?? '');
  const onceHome =
    (await tryOr('', async () => (await $.env.get('ONCE_UPON_HOME')) ?? '')) ||
    `${home}/.once-upon`;
  const config = await tryOr<Record<string, unknown>>({}, async () =>
    JSON.parse(await readText($, `${onceHome}/config.json`)),
  );
  const pathOf = (key: string): string => {
    const value = config[key];
    if (typeof value !== 'string' || !value) {
      return '';
    }
    return value.startsWith('~/') ? `${home}/${value.slice(2)}` : value;
  };
  return { progress: pathOf('board_progress_file'), ledger: pathOf('board_ledger_file') };
}

/** This session's id as the ledger writes it: the first 8 characters, or "" when the engine gives none. */
const sid8Of = ($: Mod$): Promise<string> =>
  tryOr('', async () => String((await $.session.id()) ?? '').slice(0, 8));

/** The rows the engine lists, or [] when it cannot say (the ledger's later [running] line still clears most waiting rows). */
const listedRows = ($: Mod$): Promise<RowProps[]> =>
  tryOr<RowProps[]>([], async () => (await $.agent.list()) ?? []);

/** A column of one blue line per waiting agent. `h` is the engine's element factory (the `@jsx h` of its example mods); without it a plain element object is used. */
async function bandOf($: Mod$, e: RenderEvent, lines: string[]): Promise<unknown> {
  const table = await tryOr<Record<string, unknown>>({}, () => $.ui.resolve(e));
  const factory = (globalThis as { h?: (...args: unknown[]) => unknown }).h;
  const make = (name: string, props: Record<string, unknown>, children: unknown[]): unknown =>
    typeof factory === 'function'
      ? factory(table[name] ?? name, props, ...children)
      : { type: table[name] ?? name, props, children };
  return make(
    'Box',
    { flexDirection: 'column' },
    lines.map((line) => make('Text', { color: WAITING_COLOR, wrap: 'truncate-end' }, [line])),
  );
}

/** The files' model for the row, else the ledger's for the beat's tag (or the row's name). */
async function rowModel(
  $: Mod$,
  props: RowProps,
  tag: string | undefined,
  ledger: string,
  cache: Map<string, string>,
): Promise<string> {
  const sid8 = (await sid8Of($)) || undefined;
  return (await modelFromFiles($, props, cache)) || modelOf(ledger, tag ?? props.name ?? '', sid8);
}

export const register = (listen: On): void => {
  const cache = new Map<string, string>();
  let probed = false;
  listen('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const props = (e.props ?? {}) as RowProps & { columns?: number };
    if (!probed) {
      probed = true;
      await logProbeOnce($, props);
    }
    const files = await filesOf($);
    const beats = files.progress ? parseBeats(await readText($, files.progress)) : [];
    const now = Number(await $.clock.now());
    const beat = newestBeatFor(props, beats, now);
    const ledger = files.ledger ? await readText($, files.ledger) : '';
    const model = await rowModel($, props, beat?.tag, ledger, cache);
    if (!beat) {
      return model
        ? next({
            ...e,
            props: { ...props, body: formatPlainRow(props, model, now, props.columns) },
          })
        : next(e);
    }
    const body = formatBeatRow(props, beat, model, now, props.columns);
    return next({ ...e, props: { ...props, body } });
  });

  // Waiting agents are not listed by the Agent tool, so no AgentRow exists for them: show them above the prompt.
  listen('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // A survey holds the band first: leave it to whoever draws it.
    if (e.props?.hasSurvey) {
      return next(e);
    }
    const sid8 = await sid8Of($);
    const files = await filesOf($);
    if (!sid8 || !files.ledger) {
      return next(e);
    }
    const now = Number(await $.clock.now());
    const waiting = waitingAgents(await readText($, files.ledger), sid8, now);
    if (waiting.length === 0) {
      return next(e);
    }
    const listed = await listedRows($);
    const shown = waiting.filter((agent) => !isListed(agent, listed));
    if (shown.length === 0) {
      return next(e);
    }
    const wide = Number(e.props?.bodyColumns) || BAND_WIDTH;
    return bandOf(
      $,
      e,
      shown.map((agent) => formatWaitingLine(agent, wide - BAND_RESERVE)),
    );
  });
};
