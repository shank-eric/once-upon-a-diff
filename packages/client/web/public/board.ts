/*
 * The agent board page: the Claude Code sessions running now, one card each, in a column for where they stand
 * (working, agent checks, waiting, done; thinking, research, idle and error when there are any, and sessions with no prompt yet as a Blank strip) and a lane for their repo, with the background agents
 * inside their parent's card or, when they registered a lane, on a card in that lane. The data is
 * GET /api/board (board/src/index.ts), polled every few seconds. The page's key (the link's #key=, which
 * the extension's Open board button opens) reaches the board's routes and nothing else.
 *
 * The page is one Preact tree (ADR-14) drawn into the app element. Its root polls (usePoll) and Preact redraws
 * with keys, so focus, scroll and half-typed text stay. The regions (public/board/<region>) are its components; the page
 * holds what they share: the remembered settings, the bridge and the choice of which view draws a card.
 */
import { html, render, useEffect } from '/assets/preact.mjs';
import { createClient, type Transport } from '/assets/bridge-client/client.ts';
import { createUsage } from '/assets/bridge-client/usage.ts';
import { ROUTES } from '/assets/contracts/routes.ts';
import { authHeader, keyRefused, startAuth } from '/assets/local/auth.ts';
import { notConnectedHtml } from '/assets/local/not-connected.ts';
import { focusSession, type Api } from '/assets/board/shared.ts';
import { VoicePanel } from '/assets/board/voice/voice-panel.ts';
import type { BoardData } from '/assets/types.ts';

import { Columns } from '/assets/board/columns/columns.ts';
import { arrange } from '/assets/board/columns/layout.ts';
import { columnsView } from '/assets/board/columns-view.ts';
import { Listeners } from '/assets/board/columns/listeners.ts';
import { Helpers } from '/assets/board/columns/standing-helpers.ts';
import { useAddPanel, useBacklogDnd } from '/assets/board/backlog/backlog.ts';
import { filtered } from '/assets/board/lane-filter.ts';
import { useBoardSettings } from '/assets/board/settings.ts';
import { useBoardPoll } from '/assets/board/use-board-poll.ts';
import { Header } from '/assets/board/header/header.ts';
import { summaryText } from '/assets/board/header/summary-text.ts';
import { parseServerTiming, timingText, refreshNote } from '/assets/board/header/timing-text.ts';
import { useBusy } from '/assets/ui-kit/components/action-button.ts';
import { Worktrees } from '/assets/board/worktrees/worktrees.ts';

const app = document.getElementById('ou-board-app') as HTMLElement;
const KEY = new URLSearchParams(location.hash.slice(1)).get('key') || '';
/** Hands the key to the server when the host takes a cookie; calls wait for that so the cookie is there. */
const authed = startAuth(KEY, '/api/board');
/** The Server-Timing header of the last /api/board answer: how long the bridge's build took and the machine's load. */
let boardServerTiming: string | null = null;

/** The board's way to the bridge for the contracts package's client: its key (or its cookie), once the host's auth has settled. */
const transport: Transport = async ({ method, path, body, signal }) => {
  await authed;
  try {
    const response = await fetch(path, {
      method,
      cache: 'no-store',
      signal,
      headers: {
        ...authHeader(),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: unknown = await response.json().catch(() => ({}));
    if (path === '/api/board') {
      boardServerTiming = response.headers.get('Server-Timing');
    }
    if (!response.ok) {
      if (response.status === 401) {
        keyRefused(); // a key saved by an earlier visit that the bridge no longer takes
      }
      const message = (json as { error?: string }).error;
      return {
        ok: false,
        status: response.status,
        body: json,
        error: message || `HTTP ${response.status}`,
      };
    }
    return { ok: true, status: response.status, body: json };
  } catch (err) {
    return { ok: false, status: 0, error: (err as Error).message };
  }
};

/** The typed calls to the bridge: `bridge.ask(ROUTES.name, {body})` answers, or throws a BridgeError with the bridge's message and status. */
const bridge = createClient(transport);

/** Counts the page's UI-only actions for the usage capture and sends them to the bridge in batches (names and counts only). */
const usage = createUsage(async (counts) => {
  const reply = await bridge.call(ROUTES.usageCount, { body: { counts } });
  return reply.ok ? reply.body : null;
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    void usage.flush();
  }
});

/** The voice panel's 1 s poll: the session's lines with their status, without a board build. */
const fetchVoiceLines = (session: string, signal: AbortSignal) =>
  bridge.ask(ROUTES.boardVoiceLines, { query: { session } }, { signal }).then((got) => got.lines);

const EMPTY: BoardData = {
  at: '',
  status_source: 'registry',
  warning: null,
  voice: null,
  voice_start: null,
  editors: [],
  voice_paused: false,
  listeners: [],
  helpers: [],
  blank: [],
  lanes: [],
  worktrees: null,
  usage: null,
};

/** The notice that replaces the board: one failed poll keeps the last board on screen (the next one is likely fine); a second in a row, or none yet to keep, shows it. */
function loadFailure(view: {
  data: unknown;
  error: { message?: string; status?: number } | null;
  failed: number;
}) {
  if (!view.error || (view.failed < 2 && view.data)) {
    return null;
  }
  // refused for want of a key: say how to connect (the poll fills the board in once there is a cookie)
  const refused = [401, 403].includes(view.error.status ?? 0);
  return refused
    ? html`<div dangerouslySetInnerHTML=${{ __html: String(notConnectedHtml()) }}></div>`
    : html`<p class="ou-local-error">Couldn't load the board: ${view.error.message}</p>`;
}

/** The page: the board as last polled, and what went wrong with the polls since (none when the last one worked). */
function BoardApp() {
  const { view, polled, stale } = useBoardPoll((signal) =>
    bridge.ask(ROUTES.board, undefined, { signal }),
  );
  const { refresh } = view;
  const full = view.data ?? EMPTY;
  const api: Api = { bridge, board: full, refresh, count: usage.count };
  const settings = useBoardSettings();
  const { laneFilter, tabs, treesOpen } = settings;
  const add = useAddPanel(api);
  const dnd = useBacklogDnd(api);
  const voiceBusy = useBusy();

  const data = filtered(full, laneFilter);
  const now = Date.now();
  const layout = arrange(data, settings.hideOnAuthor, now);
  const { count } = layout;
  // what is on you: a question, a story to review, comments to answer
  const onYou = count('waiting') + count('ready') + count('back');
  useEffect(() => {
    document.title = onYou ? `(${onYou}) Agent board` : 'Agent board';
  }, [onYou]);

  const columns = columnsView({ layout, data, now, api, settings, add, dnd });
  const note = refreshNote(parseServerTiming(boardServerTiming), Boolean(stale));
  const summary = summaryText(count, data.status_source, note);

  // the first poll is still on its way: the line the server put in the page
  if (!view.data && !view.error) {
    return html`<p class="ou-local-muted ou-local-loading">Loading the board…</p>`;
  }
  return html`${
    loadFailure(view) ||
    html`<${Header} summary=${summary} timing=${timingText(parseServerTiming(boardServerTiming), polled.current)} data=${data} now=${now} filter=${laneFilter} filterOn=${data !== full} onFilter=${settings.setLaneFilter} tabs=${tabs} onToggleTabs=${() => {
      usage.count('board.tab.switch');
      settings.setTabs(!tabs);
    }} api=${api} busy=${voiceBusy} />
    ${data.warning && html`<p class="ou-board-warning">${data.warning}</p>`}
    <main class=${stale ? 'ou-board ou-board-stale' : 'ou-board'}>
      <${Columns} view=${columns} />
      ${data.worktrees && html`<${Worktrees} trees=${data.worktrees} now=${now} open=${treesOpen} onToggle=${() => settings.setTreesOpen(!treesOpen)} api=${api} />`}
      <${Listeners} repos=${data.listeners} now=${now} api=${api} />
      <${Helpers} helpers=${data.helpers} now=${now} api=${api} />
    </main>`
  }
  <${VoicePanel}
    voice=${view.failed >= 2 ? null : full.voice}
    root=${app}
    pause=${(paused: boolean) => bridge.ask(ROUTES.boardVoicePause, { body: { paused } })}
    fetchLines=${fetchVoiceLines}
    onChanged=${refresh}
    onFocus=${(session: string) => focusSession(bridge, session)}
    count=${usage.count}
  />`;
}

// the "Loading the board…" line the server put there
app.textContent = '';
render(html`<${BoardApp} />`, app);
