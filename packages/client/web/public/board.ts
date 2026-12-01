/*
 * The agent board page: the Claude Code sessions running now, one card each, in a column for where they stand
 * (working, agent checks, waiting, done; thinking, research, idle and error when there are any, and sessions with no prompt yet as a Blank strip) and a lane for their repo, with the background agents
 * inside their parent's card or, when they registered a lane, on a card in that lane. The data is
 * GET /api/board (board/src/board/index.ts), polled every few seconds. The page's key (the link's #key=, which
 * the extension's Open board button opens) reaches the board's routes and nothing else.
 *
 * The page is one Preact tree (ADR-14) drawn into the app element. Its root polls (usePoll) and Preact redraws
 * with keys, so focus, scroll and half-typed text stay. The regions (public/board/<region>) are its components; the page
 * holds what they share: the remembered settings, the bridge and the choice of which view draws a card.
 */
import { html, render, useEffect, useRef, useState } from '/assets/preact.mjs';
import { createClient, type Transport } from '/assets/bridge-client/client.ts';
import { createPoll } from '/assets/bridge-client/poll.ts';
import { usePoll } from '/assets/bridge-client/use-poll.ts';
import { createUsage } from '/assets/bridge-client/usage.ts';
import { ROUTES } from '/assets/contracts/routes.ts';
import { authHeader, keyRefused, startAuth } from '/assets/local/auth.ts';
import { notConnectedHtml } from '/assets/local/not-connected.ts';
import { focusSession, useSetting, type Api } from '/assets/board/shared.ts';
import { VoicePanel } from '/assets/board/voice/voice-panel.ts';
import type { BoardCard, BoardData } from '/assets/types.ts';

import { Columns, type ColumnsView } from '/assets/board/columns/columns.ts';
import { arrange } from '/assets/board/columns/layout.ts';
import { Card } from '/assets/board/columns/card.ts';
import { Listeners } from '/assets/board/columns/listeners.ts';
import { Helpers } from '/assets/board/columns/standing-helpers.ts';
import { BacklogCard, useAddPanel, useBacklogDnd } from '/assets/board/backlog/backlog.ts';
import { sameLaneKey } from '/assets/terms/lane-key.ts';
import { Header } from '/assets/board/header/header.ts';
import {
  parseServerTiming,
  timingText,
  refreshNote,
  isOldBoard,
  newPollLog,
  pollEnded,
  pollStarted,
  type PollLog,
} from '/assets/board/header/timing-text.ts';
import { useBusy } from '/assets/ui-kit/components/action-button.ts';
import { Worktrees } from '/assets/board/worktrees/worktrees.ts';

const POLL_MS = 3000;
/** A hidden tab's slow poll: the board it shows on return is at most this old, and the focus load then brings it current. */
const HIDDEN_POLL_MS = 30000;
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

/** Remembered settings: the Idle and Worktrees lanes' folds, the repo headings' folds, whether PRs waiting on their author are hidden, and the repo filter. */
/** The voice panel's 1 s poll: the session's lines with their status, without a board build. */
const fetchVoiceLines = (session: string, signal: AbortSignal) =>
  bridge.ask(ROUTES.boardVoiceLines, { query: { session } }, { signal }).then((got) => got.lines);

const isOpen = (text: string) => text !== 'false';
const asText = (value: unknown) => String(value);

/** The worktrees section as the lane filter leaves it: its listed ones, those on its cards, and the counts of both. */
function narrowed(
  trees: NonNullable<BoardData['worktrees']>,
  lanes: BoardData['lanes'],
  laneFilter: string,
): NonNullable<BoardData['worktrees']> {
  const items = trees.items.filter((tree) => sameLaneKey(tree.lane, laneFilter));
  const onCards = lanes
    .filter((lane) => sameLaneKey(lane.key, laneFilter))
    .reduce(
      (sum, lane) =>
        sum + lane.cards.reduce((count, one) => count + (one.worktrees?.length ?? 0), 0),
      0,
    );
  return {
    ...trees,
    items,
    on_cards: onCards,
    removable: items.filter((tree) => tree.removable).length,
    size_kb: items.reduce((sum, tree) => sum + (tree.size_kb ?? 0), 0),
  };
}

/** The board narrowed to the filter's lane: its lanes, blank sessions and listeners (a gone lane means All). */
function filtered(data: BoardData, laneFilter: string): BoardData {
  if (!laneFilter || !data.lanes.some((lane) => sameLaneKey(lane.key, laneFilter))) {
    return data;
  }
  return {
    ...data,
    lanes: data.lanes.filter((lane) => sameLaneKey(lane.key, laneFilter)),
    blank: data.blank.filter((group) => sameLaneKey(group.key, laneFilter)),
    editors: data.editors.filter((editor) => sameLaneKey(editor.lane, laneFilter)),
    listeners: data.listeners.filter((entry) => sameLaneKey(entry.repo, laneFilter)),
    worktrees: data.worktrees && narrowed(data.worktrees, data.lanes, laneFilter),
  };
}

const EMPTY: BoardData = {
  at: '',
  status_source: 'registry',
  warning: null,
  voice: null,
  phone: null,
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

/** The page: the board as last polled, and what went wrong with the polls since (none when the last one worked). */
function BoardApp() {
  // what this page measured of its polls (the tooltip on the summary): read at each redraw, which every poll causes
  const polled = useRef<PollLog>(newPollLog());
  // a board older than a few seconds when the tab is looked at again is shown as stale until the fetch that return starts lands
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const onReturn = () => setStale((was) => was || isOldBoard(polled.current, Date.now()));
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        polled.current.hiddenSince = true;
      } else {
        onReturn();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
    };
  }, []);
  const view = usePoll(
    async (signal) => {
      const start = Date.now();
      pollStarted(polled.current, start);
      const answer = await bridge.ask(ROUTES.board, undefined, { signal });
      pollEnded(polled.current, start, Date.now());
      setStale(false);
      return answer;
    },
    { everyMs: POLL_MS },
  );
  const { refresh } = view;
  // the visible poll skips a hidden tab, so this one keeps the board from going stale there
  useEffect(() => {
    const hidden = createPoll<void>({
      everyMs: HIDDEN_POLL_MS,
      whenHidden: true,
      load: () => refresh(),
      onChange: () => {},
    });
    hidden.start();
    return () => hidden.stop();
  }, [refresh]);
  const full = view.data ?? EMPTY;
  const api: Api = { bridge, board: full, refresh, count: usage.count };
  const [laneFilter, setLaneFilter] = useSetting('ou-board-filter', '', String, asText);
  const [idleOpen, setIdleOpen] = useSetting('ou-board-idle-open', true, isOpen, asText);
  const [somedayOpen, setSomedayOpen] = useSetting(
    'ou-board-someday-open',
    false,
    (text) => text === 'true',
    asText,
  );
  const [onHoldOpen, setOnHoldOpen] = useSetting(
    'ou-board-onhold-open',
    false,
    (text) => text === 'true',
    asText,
  );
  const [treesOpen, setTreesOpen] = useSetting('ou-board-worktrees-open', true, isOpen, asText);
  const [hideOnAuthor, setHideOnAuthor] = useSetting(
    'ou-board-hide-on-author',
    false,
    (text) => text === 'true',
    asText,
  );
  const [tabs, setTabs] = useSetting('ou-board-tabs', false, (text) => text === 'true', asText);
  /** A repo heading's fold in a column is remembered, as "<column>/<heading>". */
  const [collapsed, setCollapsed] = useSetting(
    'ou-board-collapsed-lanes',
    new Set<string>(),
    (text) => {
      const saved = JSON.parse(text);
      return new Set<string>(
        Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [],
      );
    },
    (ids) => JSON.stringify([...ids]),
  );
  const add = useAddPanel(api);
  const dnd = useBacklogDnd(api);
  const voiceBusy = useBusy();

  const data = filtered(full, laneFilter);
  const now = Date.now();
  const layout = arrange(data, hideOnAuthor, now);
  const { count } = layout;
  // what is on you: a question, a story to review, comments to answer
  const onYou = count('waiting') + count('ready') + count('back');
  useEffect(() => {
    document.title = onYou ? `(${onYou}) Agent board` : 'Agent board';
  }, [onYou]);

  const columns: ColumnsView = {
    layout,
    now,
    api,
    blank: data.blank,
    editors: data.editors,
    collapsed,
    onFold: (id) => {
      usage.count('board.lane.toggle');
      const next = new Set(collapsed);
      if (!next.delete(id)) {
        next.add(id);
      }
      setCollapsed(next);
    },
    hideOnAuthor,
    tabs,
    onToggleAuthors: () => setHideOnAuthor(!hideOnAuthor),
    idleOpen,
    onToggleIdle: () => {
      usage.count('board.idle.toggle');
      setIdleOpen(!idleOpen);
    },
    somedayOpen,
    onToggleSomeday: () => {
      usage.count('board.someday.toggle');
      setSomedayOpen(!somedayOpen);
    },
    onHoldOpen,
    onToggleOnHold: () => {
      usage.count('board.onhold.toggle');
      setOnHoldOpen(!onHoldOpen);
    },
    // a Backlog item has its own view, the others share the session card's
    renderCard: (card: BoardCard) =>
      card.kind === 'backlog'
        ? html`<${BacklogCard} key=${card.id} card=${card} now=${now} api=${api} dnd=${dnd.cardDnd(card)} />`
        : html`<${Card} key=${card.id} card=${card} now=${now} api=${api} />`,
    slots: { backlog: { head: add.head, form: add.form, listProps: dnd.listProps } },
  };
  const note = refreshNote(parseServerTiming(boardServerTiming), Boolean(stale));
  const summary = [
    ...(count('backlog') ? [`${count('backlog')} in backlog`] : []),
    ...(count('thinking') ? [`${count('thinking')} thinking`] : []),
    `${count('working')} working`,
    `${count('waiting')} waiting`,
    ...(count('research') ? [`${count('research')} research`] : []),
    ...(count('checks') ? [`${count('checks')} in agent checks`] : []),
    `${count('ready')} ready for your review`,
    ...(count('ship') ? [`${count('ship')} ready to ship`] : []),
    `${count('back')} back to you`,
    `status from ${data.status_source}`,
    ...(note ? [note] : []),
  ].join(' · ');

  // the first poll is still on its way: the line the server put in the page
  if (!view.data && !view.error) {
    return html`<p class="ou-local-muted ou-local-loading">Loading the board…</p>`;
  }
  // refused for want of a key: say how to connect (the poll fills the board in once there is a cookie)
  const refused = [401, 403].includes((view.error as { status?: number } | null)?.status ?? 0);
  const notConnected = html`<div dangerouslySetInnerHTML=${{ __html: String(notConnectedHtml()) }}></div>`;
  const loadFailed = html`<p class="ou-local-error">Couldn't load the board: ${view.error?.message}</p>`;
  // one failed poll keeps the last board on screen (the next one is likely fine); a second in a row, or none yet to keep, shows it
  let failure = null;
  if (view.error && (view.failed >= 2 || !view.data)) {
    failure = refused ? notConnected : loadFailed;
  }
  return html`${
    failure ||
    html`<${Header} summary=${summary} timing=${timingText(parseServerTiming(boardServerTiming), polled.current)} data=${data} now=${now} filter=${laneFilter} filterOn=${data !== full} onFilter=${setLaneFilter} tabs=${tabs} onToggleTabs=${() => {
      usage.count('board.tab.switch');
      setTabs(!tabs);
    }} api=${api} busy=${voiceBusy} />
    ${data.warning && html`<p class="ou-board-warning">${data.warning}</p>`}
    <main class=${stale ? 'ou-board ou-board-stale' : 'ou-board'}>
      <${Columns} view=${columns} />
      ${data.worktrees && html`<${Worktrees} trees=${data.worktrees} now=${now} open=${treesOpen} onToggle=${() => setTreesOpen(!treesOpen)} api=${api} />`}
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
