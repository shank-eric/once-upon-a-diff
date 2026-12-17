import { test } from 'node:test';
import assert from 'node:assert/strict';
import { document, root, saved, tick, fire, window } from './dom-env.ts';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { render } from '@once-upon-a-diff/ui-kit/vendor/preact.mjs';
import { BACKLOG_NOTE_MAX } from '@once-upon-a-diff/terms/text';
import type {
  BoardAgent,
  BoardCard,
  BoardData,
  BoardEditor,
  BoardVoice,
  BoardWorktree,
} from '@once-upon-a-diff/contracts/types';

/*
 * The board page itself, loaded as the browser loads it with a fake bridge behind fetch and linkedom for a DOM: one Preact
 * tree in the app element, the poll feeding it, and each region's main interactions (add, drag, filter, the Idle
 * fold, the voice buttons, Clean up) driven with the events a browser would send.
 */
const voice: BoardVoice = {
  name: 'clarifi-f9',
  title: 'ClariFi f9',
  repo: 'acme/widgets',
  lane: 'widgets',
  branch: 'main',
  status: 'listening',
  since: null,
  agents: { running: 0, waiting: 0, review: 0 },
  session: 'sess-1',
  can_focus: true,
  context: null,
  lines: [{ who: 'voice', text: 'hello', at: 1 }],
};
const card = (over: Partial<BoardCard>): BoardCard => ({
  id: 'c',
  kind: 'work',
  title: 'A card',
  repo: 'acme/widgets',
  branch: null,
  lane: 'widgets',
  column: 'working',
  detail: null,
  since: '2026-10-29T10:00:00Z',
  pr: null,
  story: null,
  building: null,
  sessions: [],
  agents: [],
  parent: null,
  focus_session: null,
  can_focus: false,
  listening: null,
  build: null,
  ...over,
});
const backlog = (id: string, lane = 'widgets'): BoardCard =>
  card({
    id: `backlog:${id}`,
    kind: 'backlog',
    title: `Item ${id}`,
    lane,
    repo: `acme/${lane}`,
    column: 'backlog',
    backlog: {
      id,
      added_by: 'board',
      started: null,
      start_line: `once-upon backlog start ${id}`,
    },
  });
const tree: BoardWorktree = {
  path: '/work/old-one',
  name: 'old-one',
  repo: 'acme/widgets',
  lane: 'widgets',
  main: '/work/widgets',
  branch: 'old/one',
  last_commit_at: null,
  state: 'clean',
  modified: 0,
  untracked: 0,
  unpushed: 0,
  size_kb: 10,
  pr: { number: null, state: 'none' },
  verdict: 'merged',
  in_use: [],
  locked: false,
  ignored: [],
  stories: [],
  attention: null,
  stale: false,
  removable: true,
  keep: [],
  deletes_branch: false,
};
const idleCard = card({
  id: 'idle-1',
  kind: 'session',
  title: 'Resting session',
  column: 'idle',
  sessions: [
    {
      id: 'idle-s',
      title: 'resting',
      cwd: '/work/widgets',
      branch: null,
      status: 'idle',
      detail: null,
      since: null,
      source: 'registry',
      focus: false,
    },
  ],
});
const board = (over: Partial<BoardData> = {}): BoardData => ({
  at: '2026-10-29T12:00:00Z',
  status_source: 'registry',
  warning: null,
  voice,
  voice_start: null,
  editors: [],
  voice_paused: false,
  listeners: [],
  helpers: [],
  blank: [],
  lanes: [
    {
      key: 'widgets',
      name: 'widgets',
      cards: [
        backlog('bl_1'),
        backlog('bl_2'),
        backlog('bl_3'),
        card({ id: 'w-1', title: 'Working on it' }),
        idleCard,
      ],
    },
    {
      key: 'gadgets',
      name: 'gadgets',
      cards: [backlog('bl_9', 'gadgets'), card({ id: 'g-1', lane: 'gadgets' })],
    },
  ],
  worktrees: {
    at: null,
    scanning: false,
    total: 1,
    on_cards: 0,
    removable: 1,
    size_kb: 10,
    items: [tree],
    prunable: [],
  },
  usage: {
    at: '2026-10-29T12:00:00Z',
    five_hour: { percent: 75, resets_at: null },
    seven_day: { percent: 20, resets_at: null },
  },
  ...over,
});

const alerts: string[] = [];
let answer: () => BoardData | Error = () => board();
let prDraftAnswer: { title: string; body: string } | null = null;
let prDraftFails = false;
function prDraftReply() {
  if (prDraftFails) {
    throw new Error('bridge restarting');
  }
  return { ok: true, status: 200, json: async () => ({ draft: prDraftAnswer }) };
}
/** A status the bridge refuses polls with (401 for no key), or 0 for answering. */
let refuse = 0;
type Sent = { method: string; path: string; body?: Record<string, unknown> };
const requests: Sent[] = [];
/** A POST path the bridge refuses with this status and reason. */
const refused = new Map<string, { status: number; error: string }>();
/** A POST path held until `release` is called, to see a button while its call is out. */
const held = new Map<string, Promise<void>>();
/** While set, the board's GET waits for it (after it is counted), to see a button while the load that follows its call is out. */
let heldBoard: Promise<void> | null = null;
let poll = () => {};
/** How many times the page has loaded the board (the poll's GETs), to see which actions made it load again. */
let boardGets = 0;
/**
 * The room the columns area has, as the tabs measure it (linkedom has no layout): wide by default. A resize tells the
 * page's observers. The default board needs 1560px for its 7 columns.
 */
const WIDE = 2000;
const NARROW = 1200;
let room = WIDE;
const observers = new Set<() => void>();
const resizeTo = async (width: number) => {
  room = width;
  observers.forEach((measure) => measure());
  await tick();
  await tick();
};
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
  get: () => room,
  configurable: true,
});
Object.assign(globalThis, {
  ResizeObserver: class {
    measure: () => void;
    constructor(measure: () => void) {
      this.measure = measure;
    }
    observe() {
      observers.add(this.measure);
    }
    disconnect() {
      observers.delete(this.measure);
    }
  },
});
const BOARD_POLL_MS = 3000;
const HIDDEN_POLL_MS = 30000;
let hiddenPoll = () => {};
const realSetTimeout = globalThis.setTimeout;
// the page's usage counter arms a real 60 s timer on its first count (board.ts keeps the counter to itself, so the test cannot
// flush it, as the local page's tests do): the timers that long are cleared when the tests end, or they keep the process up
const longTimers = new Set<number>();
test.after(() => longTimers.forEach((timer) => clearTimeout(timer)));
Object.assign(globalThis, {
  location: { hash: '' },
  alert: (text: string) => void alerts.push(text),
  matchMedia: () => ({ matches: false }),
  // the page polls on a timer (3 s): the test calls the poll itself; any other timer is a real one
  setTimeout: (callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay === BOARD_POLL_MS) {
      poll = callback;
      return 0;
    }
    if (delay === HIDDEN_POLL_MS) {
      hiddenPoll = callback;
      return 0;
    }
    const timer = realSetTimeout(callback, delay, ...rest);
    if (delay !== undefined && delay >= 10_000) {
      longTimers.add(timer);
    }
    return timer;
  },
  fetch: async (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      requests.push({ method, path, body: init?.body ? JSON.parse(init.body) : undefined });
      await held.get(path);
      const refusal = refused.get(path);
      if (refusal) {
        return {
          ok: false,
          status: refusal.status,
          json: async () => ({ error: refusal.error }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, url: 'http://x/story?k=1', session: 'clarifi-da' }),
      };
    }
    if (path.startsWith('/api/board/pr-draft')) {
      requests.push({ method, path, body: undefined });
      return prDraftReply();
    }
    boardGets++;
    const headers = {
      get: (name: string) => (name === 'Server-Timing' ? 'build;dur=120, load;desc="2.31"' : null),
    };
    await heldBoard;
    if (refuse) {
      return { ok: false, status: refuse, headers, json: async () => ({ error: 'no key' }) };
    }
    const result = answer();
    if (result instanceof Error) {
      throw result;
    }
    return { ok: true, status: 200, headers, json: async () => result };
  },
});
let visibility = 'visible';
Object.defineProperty(document, 'visibilityState', { get: () => visibility });
const opened: string[] = [];
const confirmed: string[] = [];
let sure = true;
Object.assign(window, {
  open: (url: string) => void opened.push(url),
  confirm: (text: string) => {
    confirmed.push(text);
    return sure;
  },
});

await import('../public/board.ts');
await tick();

const $ = (selector: string) => root.querySelector(selector) as HTMLElement | null;
const all = (selector: string) => [...root.querySelectorAll(selector)] as HTMLElement[];
const pollNow = async () => {
  poll();
  await tick();
  await tick();
};
const click = async (target: Element | null) => {
  assert.ok(target, 'the element to click is on the page');
  fire(target, 'click');
  await tick();
  await tick();
};
const cardOf = (id: string) => $(`[data-backlog-card="${id}"]`) as HTMLElement;
const order = () => all('[data-backlog-card]').map((one) => one.getAttribute('data-backlog-card'));
/** The widgets lane with its Backlog cards in this order (the bridge's answer after a move). */
const withOrder = (...ids: string[]) =>
  board({
    lanes: [
      {
        key: 'widgets',
        name: 'widgets',
        cards: [
          ...ids.map((id) => backlog(id, 'widgets')),
          card({ id: 'w-1', title: 'Working on it' }),
          idleCard,
        ],
      },
      board().lanes[1],
    ],
  });
/** The board with extra cards in the widgets lane. */
const withCards = (...cards: BoardCard[]) => {
  const world = board();
  world.lanes[0].cards.push(...cards);
  return world;
};
const idle = async () => {
  await tick();
  await tick();
};
const sentTo = (path: string) => requests.filter((one) => one.path === path);

test('the page is one Preact tree in the app element: header, columns, lanes and the voice panel', () => {
  assert.ok(root.querySelector('header h1'), 'the header');
  assert.ok($('main.ou-board .ou-board-groups'), 'the columns');
  assert.ok($('.ou-board-trees-lane'), 'the worktrees lane');
  assert.ok($('.ou-board-voice'), 'the voice tab');
  assert.ok(root.classList.contains('ou-board-has-voice'));
  assert.ok(!root.querySelector('[style*="display:contents"]'), 'no string-render wrapper');
});

test('the header says what is on the board: the summary, the usage meters and the repo filter', () => {
  assert.match(
    $('.ou-local-top-main .ou-local-muted')?.textContent as string,
    /4 in backlog · 2 working/,
  );
  const meters = all('.ou-board-meters .ou-ui-meter');
  assert.equal(meters.length, 2);
  assert.equal(meters[0].getAttribute('aria-valuenow'), '75');
  assert.ok(meters[0].className.includes('ou-ui-usage-warn'), 'yellow from 70%');
  assert.match($('[data-board-filter]')?.textContent as string, /Repo: All/);
});

test("the summary's tooltip carries the bridge's build time and load, from the board answer's Server-Timing header", () => {
  assert.match(
    $('.ou-local-top-main .ou-local-muted')?.getAttribute('title') as string,
    /^bridge build 120 ms · load 2\.31 · request \d+ ms/,
  );
});

test('a PR card GitHub has not answered lately carries an "unconfirmed" chip; one it has answered does not', async () => {
  const pr = {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    title: 'Add the thing',
    state: 'open',
    draft: false,
    branch: 'feat/x',
    author: 'octocat',
    mine: true,
    review_requested: false,
    approvals: 0,
    required: null,
    review: null,
    checks: null,
    merge: null,
    merged_at: null,
    unresolved: 0,
    viewer_at: null,
    others_at: null,
  } as const;
  const chipsOf = (id: string) =>
    [...document.querySelectorAll(`[data-card="${id}"] .ou-ui-chip`)].map((one) => one.textContent);
  try {
    answer = () =>
      withCards(
        card({ id: 'pr-old', column: 'pr_open', pr, pr_unconfirmed: true }),
        card({ id: 'pr-new', column: 'pr_open', pr }),
      );
    await pollNow();
    assert.ok(chipsOf('pr-old').includes('unconfirmed'));
    assert.ok(!chipsOf('pr-new').includes('unconfirmed'));
  } finally {
    answer = () => board();
    await pollNow();
  }
});

test('a session card shows its unregistered subagents as light rows, finished ones folded; a card without them, and the subagents themselves, add no card', async () => {
  const subagent = (key: string, state: 'running' | 'done', description: string) => ({
    key,
    name: null,
    description,
    agent_type: null,
    state,
    started_at: new Date(Date.now() - 4 * 60000).toISOString(),
    ended_at: state === 'done' ? new Date(Date.now() - 2 * 60000).toISOString() : null,
  });
  try {
    answer = () =>
      withCards(
        card({
          id: 'with-rows',
          kind: 'session',
          column: 'working',
          subagents: {
            rows: [
              subagent('a', 'running', 'look at the logs'),
              subagent('b', 'done', 'fetch the page'),
            ],
            older: 2,
          },
        }),
        card({ id: 'without-rows', kind: 'session', column: 'working' }),
      );
    await pollNow();
    const rows = (id: string) =>
      [...document.querySelectorAll(`[data-card="${id}"] .ou-ui-subagent`)].map((one) =>
        one.textContent?.replace(/\s+/g, ' ').trim(),
      );
    assert.deepEqual(rows('with-rows'), ['● look at the logs running · 4m']);
    const toggle = $('[data-card="with-rows"] [data-subagents-toggle]') as HTMLElement;
    assert.match(toggle.textContent as string, /3 finished \(2 older not shown\)/);
    assert.equal(
      document.querySelectorAll('[data-card="without-rows"] [data-subagents]').length,
      0,
    );
    const ids = all('[data-card]').map((one) => one.getAttribute('data-card'));
    assert.ok(!ids.includes('a') && !ids.includes('b'), 'no card of their own');
  } finally {
    answer = () => board();
    await pollNow();
  }
});

test('Research shows only with a card in it, sits right after Waiting, and is not counted as on you', async () => {
  const headings = () =>
    all('.ou-board-groups .ou-board-col').map((one) => one.getAttribute('aria-label'));
  const titleBefore = document.title;
  assert.ok(!headings().includes('Research'), 'no card, no column');
  try {
    answer = () =>
      withCards(card({ id: 'rs-1', kind: 'agent', column: 'research', title: 'ou-scout' }));
    await pollNow();
    const order = headings();
    assert.equal(order.indexOf('Research'), order.indexOf('Waiting') + 1, 'after Waiting');
    assert.equal($('.ou-board-c-research .ou-board-head .ou-local-muted')?.textContent, '1');
    assert.match(
      $('.ou-local-top-main .ou-local-muted')?.textContent as string,
      /· 1 research · /,
      'the summary line says so',
    );
    assert.equal(document.title, titleBefore, 'the tab title count is only what is on you');
  } finally {
    answer = () => board();
    await pollNow();
  }
  assert.ok(!headings().includes('Research'), 'gone with its card');
});

test('Thinking shows only with a card in it, sits right before Working, and is counted in the summary', async () => {
  const headings = () =>
    all('.ou-board-groups .ou-board-col').map((one) => one.getAttribute('aria-label'));
  assert.ok(!headings().includes('Thinking'), 'no card, no column');
  try {
    answer = () =>
      withCards(card({ id: 'th-1', kind: 'agent', column: 'thinking', title: 'ou-thinker' }));
    await pollNow();
    const order = headings();
    assert.equal(order.indexOf('Thinking'), order.indexOf('Working') - 1, 'before Working');
    assert.equal($('.ou-board-c-thinking .ou-board-head .ou-local-muted')?.textContent, '1');
    assert.match($('.ou-local-top-main .ou-local-muted')?.textContent as string, /· 1 thinking · /);
  } finally {
    answer = () => board();
    await pollNow();
  }
  assert.ok(!headings().includes('Thinking'), 'gone with its card');
});

test('a hidden tab keeps a slow 30 s board poll, and the 3 s poll stays quiet', async () => {
  visibility = 'hidden';
  try {
    const before = boardGets;
    await pollNow();
    assert.equal(boardGets, before, 'hidden: the 3 s poll does not fetch');
    hiddenPoll();
    await tick();
    await tick();
    assert.equal(boardGets, before + 1, 'hidden: the 30 s poll fetches');
    visibility = 'visible';
    hiddenPoll();
    await tick();
    assert.equal(boardGets, before + 1, 'visible: the 30 s poll sits out');
    await pollNow();
    assert.equal(boardGets, before + 2, 'visible: the 3 s poll fetches');
  } finally {
    visibility = 'visible';
  }
});

test('a board older than 5 s is dimmed as updating when the tab is looked at again, until a fresh one lands', async () => {
  await pollNow();
  const realNow = Date.now;
  let released = () => {};
  try {
    Date.now = () => realNow() + 20_000;
    heldBoard = new Promise<void>((resolve) => (released = resolve));
    document.dispatchEvent(new window.Event('visibilitychange'));
    await tick();
    assert.ok($('main.ou-board-stale'), 'the old board is dimmed');
    assert.match($('.ou-local-top-main .ou-local-muted')?.textContent as string, /updating…/);
    released();
    heldBoard = null;
    await pollNow();
    assert.ok(!$('main.ou-board-stale'), 'the fresh board is current');
    assert.doesNotMatch(root.textContent as string, /updating…/);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await tick();
    assert.ok(!$('main.ou-board-stale'), 'a board just loaded is not stale');
  } finally {
    Date.now = realNow;
    released();
    heldBoard = null;
  }
});

test('a poll redraws in place: the same nodes stay, so focus and scroll are not lost', async () => {
  const button = $('[data-backlog-drop="bl_1"]') as HTMLElement;
  const item = cardOf('bl_1');
  button.focus();
  answer = () => board({ warning: 'iTerm is not answering' });
  await pollNow();
  assert.match(root.textContent as string, /iTerm is not answering/);
  assert.ok($('[data-backlog-drop="bl_1"]') === button, 'the same button');
  assert.ok(document.activeElement === button, 'and it keeps the focus');
  assert.ok(cardOf('bl_1') === item, 'the same card');
  answer = () => board();
  await pollNow();
});

test('Edit opens a form on the card with its title, note and repo; Save sends only what changed; Cancel closes it', async () => {
  requests.length = 0;
  const item = cardOf('bl_1');
  assert.equal(item.querySelector('[data-backlog-edit-form]'), null);
  await click(item.querySelector('[data-backlog-edit="bl_1"]'));
  const form = item.querySelector('[data-backlog-edit-form]') as HTMLElement;
  assert.ok(form, 'the form is open on the card');
  const title = form.querySelector('[name="title"]') as HTMLInputElement;
  const note = form.querySelector('[name="note"]') as HTMLInputElement;
  const repo = form.querySelector('[name="repo"]') as HTMLInputElement;
  assert.equal(title.value, 'Item bl_1');
  assert.equal(repo.value, 'acme/widgets');
  assert.equal(
    note.getAttribute('maxlength'),
    String(BACKLOG_NOTE_MAX),
    'as long as the store allows',
  );
  title.value = '  Better title ';
  note.value = 'a new note';
  await pollNow();
  assert.ok(item.querySelector('[name="title"]') === title, 'typing stays through a poll');
  assert.equal(title.value, '  Better title ');
  fire(form, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/edit'), [
    {
      method: 'POST',
      path: '/api/board/backlog/edit',
      body: { id: 'bl_1', title: 'Better title', note: 'a new note' },
    },
  ]);
  assert.equal(item.querySelector('[data-backlog-edit-form]'), null, 'closed after the save');

  requests.length = 0;
  await click(item.querySelector('[data-backlog-edit="bl_1"]'));
  await click(item.querySelector('[data-backlog-edit-cancel]'));
  assert.equal(item.querySelector('[data-backlog-edit-form]'), null);
  assert.deepEqual(requests, []);
});

test('Edit keeps a multi-line note whole when only the title changes, and Alt+Arrow in the form does not reorder', async () => {
  requests.length = 0;
  answer = () => {
    const world = withOrder('bl_1', 'bl_2');
    world.lanes[0].cards[0].detail = 'line one\nline two';
    return world;
  };
  await pollNow();
  const item = cardOf('bl_1');
  await click(item.querySelector('[data-backlog-edit="bl_1"]'));
  const form = item.querySelector('[data-backlog-edit-form]') as HTMLElement;
  const note = form.querySelector('[name="note"]') as HTMLTextAreaElement;
  assert.equal(note.tagName, 'TEXTAREA');
  assert.equal(note.value, 'line one\nline two');
  const title = form.querySelector('[name="title"]') as HTMLInputElement;
  title.value = 'Renamed';
  fire(title, 'keydown', { key: 'ArrowDown', altKey: true });
  fire(note, 'keydown', { key: 'ArrowUp', altKey: true });
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/move'), [], 'no reorder from inside the form');
  fire(form, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/edit'), [
    { method: 'POST', path: '/api/board/backlog/edit', body: { id: 'bl_1', title: 'Renamed' } },
  ]);
  answer = () => board();
  await pollNow();
});

test('+ Add opens the panel with the title focused; typing and focus stay through polls; Escape closes it', async () => {
  assert.equal($('[data-backlog-add]'), null);
  await click($('[data-backlog-add-open]'));
  const form = $('[data-backlog-add]');
  assert.ok(form, 'the panel is open');
  assert.equal($('[data-backlog-add-open]'), null, '+ Add gives way to the panel');
  const title = $('[data-backlog-title]') as HTMLInputElement;
  assert.ok(document.activeElement === title, 'the title has the focus');
  title.value = 'half typed';
  const note = $('[name="note"]') as HTMLInputElement;
  assert.equal(
    note.getAttribute('maxlength'),
    String(BACKLOG_NOTE_MAX),
    'as long as the store allows',
  );
  note.value = 'and a note';
  await pollNow();
  assert.ok($('[data-backlog-title]') === title, 'the same input');
  assert.equal(title.value, 'half typed');
  assert.equal(note.value, 'and a note');
  assert.ok(document.activeElement === title, 'and keeps it');
  fire(document.body as unknown as Element, 'keydown', { key: 'Escape' });
  await tick();
  await tick();
  assert.equal($('[data-backlog-add]'), null, 'Escape closes it');
  assert.ok($('[data-backlog-add-open]'), '+ Add is back');
});

test('Add sends the title and note, clears the panel and closes it; Cancel closes without sending', async () => {
  requests.length = 0;
  await click($('[data-backlog-add-open]'));
  await click($('[data-backlog-cancel]'));
  assert.equal($('[data-backlog-add]'), null);
  assert.deepEqual(requests, []);

  await click($('[data-backlog-add-open]'));
  ($('[data-backlog-title]') as HTMLInputElement).value = '  Fix the thing ';
  ($('[name="note"]') as HTMLInputElement).value = 'soon';
  fire($('[data-backlog-add]') as Element, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog'), [
    {
      method: 'POST',
      path: '/api/board/backlog',
      body: { title: 'Fix the thing', note: 'soon' },
    },
  ]);
  assert.equal($('[data-backlog-add]'), null, 'closed after the add');
});

test('the Add panel’s repo menu picks the repo the item is for', async () => {
  requests.length = 0;
  await click($('[data-backlog-add-open]'));
  await click($('[data-backlog-repo]'));
  const items = [...document.querySelectorAll('.ou-menu-item')] as HTMLElement[];
  assert.deepEqual(
    items.map((one) => one.querySelector('.ou-menu-label')?.textContent),
    ['No repo', 'gadgets', 'widgets'],
  );
  await click(items[2]);
  assert.match($('[data-backlog-repo]')?.textContent as string, /Repo: widgets/);
  ($('[data-backlog-title]') as HTMLInputElement).value = 'For widgets';
  fire($('[data-backlog-add]') as Element, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog')[0].body, {
    title: 'For widgets',
    repo: 'acme/widgets',
  });
});

test('Drop is on the card, Copy start line is not: Drop asks the bridge to drop that item', async () => {
  requests.length = 0;
  assert.equal(all('[data-backlog-copy]').length, 0);
  await click($('[data-backlog-drop="bl_3"]'));
  assert.deepEqual(sentTo('/api/board/backlog/drop')[0].body, { id: 'bl_3' });
});

/*
 * One rule for every async action on the board: when its bridge call settles, worked or refused, the board loads again, and
 * the button that started it is off until then. These tests hold the call (so the button can be seen while it is out), then
 * release it, either answered or refused, and say what the page did meanwhile and after.
 */
type Outcome = {
  /** The button's `disabled` while the call was out (null: no such button on the page). */
  disabled: boolean | null;
  /** Board loads while the call was out: the refresh waits for it. */
  during: number;
  /** Board loads once it settled. */
  after: number;
  /** The button's `disabled` once settled (null: it left the page). */
  disabledAfter: boolean | null;
  alerts: string[];
};
async function settle(
  path: string,
  press: () => Promise<unknown>,
  button: () => Element | null,
  refusal?: string,
): Promise<Outcome> {
  let release = () => {};
  held.set(path, new Promise<void>((resolve) => (release = resolve)));
  if (refusal) {
    refused.set(path, { status: 409, error: refusal });
  }
  alerts.length = 0;
  const before = boardGets;
  await press();
  const state = () => (button() as HTMLButtonElement | null)?.disabled ?? null;
  const out = { disabled: state(), during: boardGets - before };
  release();
  await idle();
  await idle();
  await idle();
  held.delete(path);
  refused.delete(path);
  return { ...out, after: boardGets - before, disabledAfter: state(), alerts: [...alerts] };
}
/** Success, then a refusal, of the same press: the board loads once after each, the button is off while out and on after. */
async function bothWays(
  path: string,
  press: () => Promise<unknown>,
  button: () => Element | null,
  alertText: RegExp | null,
  options: { gone?: boolean } = {},
) {
  const worked = await settle(path, press, button);
  assert.equal(worked.disabled, true, 'off while the call is out');
  assert.equal(worked.during, 0, 'the refresh waits for the call');
  assert.equal(worked.after, 1, 'a call that worked loads the board');
  assert.deepEqual(worked.alerts, []);
  assert.equal(worked.disabledAfter, options.gone ? null : false);
  await pollNow();
  const refusedOne = await settle(path, press, button, 'it moved on');
  assert.equal(refusedOne.disabled, true, 'off while the call is out');
  assert.equal(refusedOne.during, 0);
  assert.equal(refusedOne.after, 1, 'a refused call loads the board too');
  assert.equal(refusedOne.disabledAfter, false, 'and gives the button back');
  if (alertText) {
    assert.equal(refusedOne.alerts.length, 1);
    assert.match(refusedOne.alerts[0], alertText);
  }
  return refusedOne;
}

test('rule: Drop and Someday load the board after a call that worked and after one that was refused', async () => {
  requests.length = 0;
  answer = () => board();
  await pollNow();
  await bothWays(
    '/api/board/backlog/drop',
    () => click($('[data-backlog-drop="bl_3"]')),
    () => $('[data-backlog-drop="bl_3"]'),
    /Couldn't drop it: it moved on/,
  );
  await bothWays(
    '/api/board/backlog/someday',
    () => click($('[data-backlog-someday="bl_1"]')),
    () => $('[data-backlog-someday="bl_1"]'),
    /Couldn't set it aside: it moved on/,
  );
});

/** Presses a button with its call and then the board load that follows it held in turn, and says whether the button was off through both. */
async function offThroughRefresh(
  path: string,
  press: () => Promise<unknown>,
  button: () => Element | null,
) {
  const off = () => (button() as HTMLButtonElement | null)?.disabled;
  let releaseCall = () => {};
  let releaseBoard = () => {};
  held.set(path, new Promise<void>((resolve) => (releaseCall = resolve)));
  heldBoard = new Promise<void>((resolve) => (releaseBoard = resolve));
  const before = boardGets;
  await press();
  assert.equal(off(), true, 'off while the call is out');
  releaseCall();
  await idle();
  await idle();
  assert.equal(boardGets - before, 1, 'the call settled and the board load started');
  const throughLoad = off();
  releaseBoard();
  await idle();
  await idle();
  const after = off();
  held.delete(path);
  heldBoard = null;
  assert.equal(throughLoad, true, 'still off while the board load that follows is out');
  assert.equal(after, false, 'back once the load is done');
}

test('rule: a button stays off until the board load after its call is done, for a backlog action and the header', async () => {
  answer = () => board({ voice_start: START });
  await pollNow();
  await offThroughRefresh(
    '/api/board/backlog/drop',
    () => click($('[data-backlog-drop="bl_3"]')),
    () => $('[data-backlog-drop="bl_3"]'),
  );
  await offThroughRefresh(
    '/api/board/voice/pause',
    () => click($('[data-voice-pause="pause"]')),
    () => $('[data-voice-pause]'),
  );
});

test('rule: a second click on Drop while its call is out sends nothing more', async () => {
  requests.length = 0;
  let release = () => {};
  held.set('/api/board/backlog/drop', new Promise<void>((resolve) => (release = resolve)));
  await click($('[data-backlog-drop="bl_3"]'));
  await click($('[data-backlog-drop="bl_3"]'));
  assert.equal(sentTo('/api/board/backlog/drop').length, 1);
  release();
  await idle();
  held.clear();
});

test('rule: Edit Save loads the board after a save and after a refusal, and its form stays open with the text on a refusal', async () => {
  requests.length = 0;
  const open = async () => {
    const item = cardOf('bl_1');
    if (!item.querySelector('[data-backlog-edit-form]')) {
      await click(item.querySelector('[data-backlog-edit="bl_1"]'));
    }
    const title = item.querySelector('[name="title"]') as HTMLInputElement;
    title.value = `Retitled ${Math.random()}`;
    return item;
  };
  const submit = async () => {
    const item = await open();
    fire(item.querySelector('[data-backlog-edit-form]') as Element, 'submit');
    await tick();
  };
  const save = () => cardOf('bl_1').querySelector('[data-backlog-edit-form] button[type="submit"]');
  const worked = await settle('/api/board/backlog/edit', submit, save);
  assert.equal(worked.disabled, true);
  assert.equal(worked.during, 0);
  assert.equal(worked.after, 1);
  assert.equal(worked.disabledAfter, null, 'the form closed after the save');
  const refusedOne = await settle('/api/board/backlog/edit', submit, save, 'it moved on');
  assert.equal(refusedOne.disabled, true);
  assert.equal(refusedOne.after, 1, 'a refused save loads the board too');
  assert.equal(refusedOne.disabledAfter, false);
  assert.match(refusedOne.alerts[0], /Couldn't save it: it moved on/);
  assert.ok(cardOf('bl_1').querySelector('[data-backlog-edit-form]'), 'the form stays open');
  await click(cardOf('bl_1').querySelector('[data-backlog-edit-cancel]'));
});

test('rule: Add loads the board after an add and after a refusal, and a refusal keeps the panel open with the text back', async () => {
  requests.length = 0;
  const add = async () => {
    if (!$('[data-backlog-add]')) {
      await click($('[data-backlog-add-open]'));
    }
    ($('[data-backlog-title]') as HTMLInputElement).value = 'Fix the thing';
    fire($('[data-backlog-add]') as Element, 'submit');
    await tick();
  };
  const button = () => $('[data-backlog-add] button[type="submit"]');
  const worked = await settle('/api/board/backlog', add, button);
  assert.equal(worked.disabled, true);
  assert.equal(worked.during, 0);
  assert.equal(worked.after, 1);
  assert.equal(worked.disabledAfter, null, 'the panel closed after the add');
  const refusedOne = await settle('/api/board/backlog', add, button, 'it moved on');
  assert.equal(refusedOne.disabled, true);
  assert.equal(refusedOne.after, 1, 'a refused add loads the board too');
  assert.equal(refusedOne.disabledAfter, false);
  assert.match(refusedOne.alerts[0], /Couldn't add it: it moved on/);
  assert.equal(($('[data-backlog-title]') as HTMLInputElement).value, 'Fix the thing');
  await click($('[data-backlog-cancel]'));
});

test('rule: Move loads the board after a move and after a refusal, and is not held back by a move that is out', async () => {
  requests.length = 0;
  answer = () => board();
  await pollNow();
  const move = () => {
    fire(cardOf('bl_1'), 'keydown', { key: 'ArrowDown', altKey: true });
    return tick();
  };
  const worked = await settle('/api/board/backlog/move', move, () => null);
  assert.equal(worked.during, 0);
  assert.equal(worked.after, 1);
  const refusedOne = await settle('/api/board/backlog/move', move, () => null, 'it moved on');
  assert.equal(refusedOne.after, 1, 'a refused move loads the board too');
  assert.match(refusedOne.alerts[0], /Couldn't move it: it moved on/);
  // a second move while one is out still goes (a burst of Alt+Arrow keeps working)
  requests.length = 0;
  let release = () => {};
  held.set('/api/board/backlog/move', new Promise<void>((resolve) => (release = resolve)));
  await move();
  await move();
  assert.equal(sentTo('/api/board/backlog/move').length, 2);
  release();
  await idle();
  held.clear();
});

test('rule: the header’s Pause, Stop and Start voice load the board after a call that worked and after a refused one', async () => {
  requests.length = 0;
  answer = () => board({ voice_start: START });
  await pollNow();
  await bothWays(
    '/api/board/voice/pause',
    () => click($('[data-voice-pause="pause"]')),
    () => $('[data-voice-pause]'),
    /Couldn't pause voice: it moved on/,
  );
  const stop = await bothWays(
    '/api/board/voice/stop',
    () => click($('[data-voice-stop]')),
    () => $('[data-voice-stop]'),
    /Couldn't stop voice: it moved on/,
  );
  assert.ok(stop);
  answer = () => board({ ...voiceOff, voice_start: START });
  await pollNow();
  await bothWays(
    '/api/board/voice/start',
    () => click($('[data-voice-start="last"]')),
    () => $('[data-voice-start="last"]'),
    /Couldn't start voice: it moved on/,
  );
  answer = () => board();
  await pollNow();
});

test('rule: Finish, Stop listening and Build story load the board after a call that worked and after a refused one', async () => {
  requests.length = 0;
  sure = true;
  const story = {
    id: 'st-ready',
    kind: 'local' as const,
    url: null,
    reviewed: false,
    unread: false,
    unread_answers: 0,
    approved_at: null,
  };
  answer = () =>
    ({
      ...withCards(
        card({ id: 'r-1', title: 'To review', column: 'ready', story }),
        card({
          id: 'b-1',
          title: 'Needs a story',
          column: 'waiting',
          build: { session: 'idle-s', prompt: '/once-upon acme/widgets#4', blocked: null },
        }),
        card({
          id: 'agent:abcdef01:done-one',
          kind: 'agent',
          title: 'done-one',
          repo: null,
          column: 'waiting',
          parent: 'main-session',
          agents: [
            {
              key: 'abcdef01:done-one',
              sid: 'abcdef01',
              name: 'done-one',
              kind: null,
              editor: null,
              state: 'done',
              review: false,
              status: 'done',
              task: null,
              model: null,
              started_at: null,
              ended_at: '2026-10-29T11:50:00Z',
              outcome: 'the result',
              stale: false,
              beat: null,
              gate: null,
              notes: null,
              clears_at: null,
              summary: null,
            },
          ],
        }),
      ),
      listeners: [
        {
          repo: 'acme/gadgets',
          active: {
            consumer: 'c-1',
            session: 'g-s',
            title: 'gadget session',
            can_focus: false,
            state: 'waiting',
            since: null,
            last_handled_at: null,
          },
          last_seen: null,
          candidates: [],
        },
        {
          repo: 'acme/widgets',
          active: null,
          last_seen: null,
          candidates: [{ id: 'l-1', title: 'listener one', status: 'idle', since: null }],
        },
      ],
    }) as BoardData;
  await pollNow();
  await bothWays(
    '/api/board/agent/finish',
    () => click($('[data-finish-agent="agent:abcdef01:done-one"]')),
    () => $('[data-finish-agent="agent:abcdef01:done-one"]'),
    /Couldn't finish it: it moved on/,
  );
  await bothWays(
    '/api/board/stop-listening',
    () => click($('[data-stop-listening="acme/gadgets"]')),
    () => $('[data-stop-listening="acme/gadgets"]'),
    /Couldn't stop it: it moved on/,
  );
  await bothWays(
    '/api/board/type',
    () => click($('[data-build="idle-s"]')),
    () => $('[data-build="idle-s"]'),
    /Couldn't type into the session: it moved on/,
  );
  // Start listening is a menu or a plain click with no button of its own to hold: it only loads the board again
  const start = await settle(
    '/api/board/type',
    () => click($('[data-start-listening="acme/widgets"]')),
    () => null,
    'it moved on',
  );
  assert.equal(start.after, 1, 'a refused Start listening loads the board too');
  assert.match(start.alerts[0], /Couldn't type into the session: it moved on/);
  // a cancelled confirm sends nothing and loads nothing
  sure = false;
  const before = boardGets;
  await click($('[data-stop-listening="acme/gadgets"]'));
  await click($('[data-build="idle-s"]'));
  assert.equal(boardGets, before);
  assert.equal(($('[data-stop-listening="acme/gadgets"]') as HTMLButtonElement).disabled, false);
  sure = true;
  answer = () => board();
  await pollNow();
});

test('rule: Open story, Push and Review are off while the link is made, and load nothing after it, worked or refused', async () => {
  requests.length = 0;
  opened.length = 0;
  const story = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'local' as const,
    url: null,
    reviewed: false,
    unread: false,
    unread_answers: 0,
    approved_at: null,
    ...over,
  });
  answer = () =>
    withCards(
      card({ id: 'r-1', title: 'To review', column: 'ready', story: story('st-ready') }),
      card({
        id: 's-1',
        title: 'To ship',
        column: 'ship',
        story: story('st-ship', { approved_at: '2026-10-29T11:00:00Z' }),
      }),
      card({
        id: 'agent:aaaaaaaa:one',
        kind: 'agent',
        title: 'one',
        column: 'ready',
        review: { branch: 'one', path: '/wt/one' },
      }),
    );
  await pollNow();
  const quiet = async (
    path: string,
    press: () => Promise<unknown>,
    button: string,
    text: RegExp,
  ) => {
    const worked = await settle(path, press, () => $(button));
    assert.equal(worked.disabled, true, 'off while the link is made');
    assert.equal(worked.after, 0, 'no board state changed, so no load');
    assert.equal(worked.disabledAfter, false);
    const refusedOne = await settle(path, press, () => $(button), 'it moved on');
    assert.equal(refusedOne.disabled, true);
    assert.equal(refusedOne.after, 0);
    assert.equal(refusedOne.disabledAfter, false);
    assert.match(refusedOne.alerts[0], text);
  };
  await quiet(
    '/api/board/open-story',
    () => click($('[data-open-local="st-ready"]')),
    '[data-open-local="st-ready"]',
    /Couldn't open the story: it moved on/,
  );
  await quiet(
    '/api/board/review',
    () => click($('[data-review="agent:aaaaaaaa:one"]')),
    '[data-review="agent:aaaaaaaa:one"]',
    /Couldn't open the review: it moved on/,
  );
  answer = () => board();
  await pollNow();
});

test('the Someday button is only on a card in the Backlog column', async () => {
  const working = { ...backlog('bl_busy'), column: 'working' as const };
  const done = { ...backlog('bl_tried'), column: 'done' as const };
  answer = () => withCards(working, done);
  await pollNow();
  assert.equal($('[data-backlog-someday="bl_busy"]'), null, 'working: no button');
  assert.equal($('[data-backlog-someday="bl_tried"]'), null, 'done: no button');
  assert.ok($('[data-backlog-someday="bl_1"]'), 'a Backlog card has it');
  answer = () => board();
  await pollNow();
});

const withHold = (id: string, hold?: 'on' | 'off', over: Partial<BoardCard> = {}): BoardCard => {
  const one = backlog(id);
  (one.backlog as { hold?: 'on' | 'off' }).hold = hold;
  return Object.assign(one, over);
};

test('Hold asks for a reason and posts it, a blank reason posts none, and Release posts off', async () => {
  requests.length = 0;
  answer = () => withCards(withHold('bl_a', 'off'), withHold('bl_b', 'off'));
  await pollNow();
  await click($('[data-backlog-hold="bl_a"]'));
  const form = $('[data-backlog-hold-form]') as HTMLElement;
  const reason = form.querySelector('input') as HTMLInputElement;
  reason.value = '  waiting on the vendor ';
  fire(form, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/hold')[0].body, {
    id: 'bl_a',
    on: true,
    reason: 'waiting on the vendor',
  });
  assert.equal($('[data-backlog-hold-form]'), null, 'closed after it');
  await click($('[data-backlog-hold="bl_b"]'));
  fire($('[data-backlog-hold-form]') as HTMLElement, 'submit');
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/hold')[1].body, { id: 'bl_b', on: true });
  await click($('[data-backlog-hold="bl_b"]'));
  await click($('[data-backlog-hold-cancel]'));
  assert.equal($('[data-backlog-hold-form]'), null, 'Cancel closes it, sending nothing');
  assert.equal(sentTo('/api/board/backlog/hold').length, 2);
  // a held card, a live run included, offers Release and no Hold
  answer = () => withCards(withHold('bl_a', 'on', { column: 'working' }));
  await pollNow();
  assert.equal($('[data-backlog-hold="bl_a"]'), null);
  await click($('[data-backlog-release="bl_a"]'));
  assert.deepEqual(sentTo('/api/board/backlog/hold')[2].body, { id: 'bl_a', on: false });
  // a closed card (no mark) has neither
  answer = () => withCards(withHold('bl_c', undefined, { column: 'done' }));
  await pollNow();
  assert.equal($('[data-backlog-hold="bl_c"]'), null);
  assert.equal($('[data-backlog-release="bl_c"]'), null);
  answer = () => board();
  await pollNow();
});

test('a poll redraw leaves the focus and the typed text of an open Hold form alone', async () => {
  answer = () => withCards(withHold('bl_a', 'off'), withHold('bl_b', 'off'));
  await pollNow();
  await click($('[data-backlog-hold="bl_a"]'));
  // the form draws and focuses on Preact's debounced render, not on the click: wait for it, not a fixed tick
  const reason = await waitFor(
    () => $('[data-backlog-hold-form] input') as HTMLInputElement | null,
    {
      label: 'the Hold form to open',
    },
  );
  await waitFor(() => document.activeElement === reason, {
    label: 'the form to focus its input as it opens',
  });
  reason.value = 'half typed';
  const other = $('[data-backlog-hold="bl_b"]') as HTMLElement;
  other.focus();
  await pollNow();
  assert.ok(document.activeElement === other, 'a redraw does not pull the focus back');
  assert.equal(($('[data-backlog-hold-form] input') as HTMLInputElement).value, 'half typed');
  await click($('[data-backlog-hold-cancel]'));
});

test('a work card that began as one backlog item holds and releases it, and one from several has no button', async () => {
  requests.length = 0;
  const one = card({ id: 'w-one', from_backlog: [{ id: 'bl_w', title: 'W', hold: 'off' }] });
  const two = card({
    id: 'w-two',
    from_backlog: [
      { id: 'bl_x', title: 'X', hold: 'off' },
      { id: 'bl_y', title: 'Y', hold: 'off' },
    ],
  });
  answer = () => withCards(one, two);
  await pollNow();
  assert.equal(all('[data-backlog-hold]').length >= 1, true);
  assert.ok($('[data-card="w-one"] [data-backlog-hold="bl_w"]'));
  assert.equal($('[data-card="w-two"] [data-backlog-hold]'), null);
  answer = () => board();
  await pollNow();
});

test('a someday card is out of the Backlog lanes and its count, in a Someday section closed until opened', async () => {
  requests.length = 0;
  const later = backlog('bl_later');
  (later.backlog as { someday?: true }).someday = true;
  answer = () => withCards(later);
  await pollNow();
  assert.equal(cardOf('bl_later'), null, 'not in the Backlog column, and the section is closed');
  assert.deepEqual(order().sort(), ['bl_1', 'bl_2', 'bl_3', 'bl_9']);
  assert.match(
    $('.ou-local-top-main .ou-local-muted')?.textContent as string,
    /4 in backlog/,
    'the summary counts the main list',
  );
  const toggle = $('[data-someday-toggle]');
  assert.match(toggle?.textContent as string, /Someday\s+1/);
  assert.equal(toggle?.getAttribute('aria-expanded'), 'false');
  await click(toggle);
  assert.equal($('[data-someday-toggle]')?.getAttribute('aria-expanded'), 'true');
  const shown = cardOf('bl_later');
  assert.ok(shown, 'the open section lists it');
  assert.ok($('[data-someday]')?.contains(shown));
  // Alt+Arrow on a someday card moves nothing: it is not in the lane's order, so a move would lose its old place
  fire(shown, 'keydown', { key: 'ArrowDown', altKey: true });
  fire(shown, 'keydown', { key: 'ArrowUp', altKey: true });
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/move'), []);
  // Back to backlog sends on:false; a main card's Someday button sends on:true
  await click(shown.querySelector('[data-backlog-someday]'));
  assert.deepEqual(sentTo('/api/board/backlog/someday')[0].body, { id: 'bl_later', on: false });
  await click($('[data-backlog-someday="bl_1"]'));
  assert.deepEqual(sentTo('/api/board/backlog/someday')[1].body, { id: 'bl_1', on: true });
  await click($('[data-someday-toggle]'));
  answer = () => board();
  await pollNow();
});

test('an on hold card is in the On hold column with its reason, in no other column, and counted in the summary', async () => {
  requests.length = 0;
  const held = card({
    id: 'w-held',
    title: 'Paused work',
    column: 'hold',
    on_hold: { reason: 'waiting on the vendor', at: '2026-11-24T10:00:00Z' },
  });
  const heldBacklog = { ...backlog('bl_held'), column: 'hold' as const };
  heldBacklog.on_hold = { reason: null, at: null };
  answer = () => withCards(held, heldBacklog);
  await pollNow();
  const column = $('.ou-board-c-hold') as HTMLElement;
  assert.ok(column.contains($('[data-card="w-held"]')), 'the work card is in On hold');
  assert.ok(column.contains(cardOf('bl_held')), 'and the backlog card');
  assert.match(column.textContent as string, /waiting on the vendor/);
  assert.match($('.ou-local-top-main .ou-local-muted')?.textContent as string, /2 on hold/);
  assert.equal($('[data-on-hold]'), null, 'the section is gone: it is a column now');
  assert.equal($('[data-someday]'), null, 'it is not the Someday section');
  answer = () => board();
  await pollNow();
  assert.equal($('.ou-board-c-hold'), null, 'released: no column');
});

test('a card waiting on its base is in On hold with what it waits for; one with a story ready says so', async () => {
  const waiting = card({
    id: 'w-base',
    title: 'Stacked work',
    kind: 'work',
    column: 'hold',
    detail: 'waits for the base card',
  });
  const parked = card({
    id: 'w-story',
    title: 'Story parked',
    column: 'hold',
    story_ready: true,
    story: {
      id: 'st-held',
      kind: 'local',
      url: null,
      reviewed: false,
      unread: false,
      unread_answers: 0,
      approved_at: null,
    },
  });
  const heldBacklog = {
    ...backlog('bl_held'),
    column: 'hold' as const,
    story_ready: true as const,
  };
  answer = () => withCards(waiting, parked, heldBacklog);
  await pollNow();
  const column = $('.ou-board-c-hold') as HTMLElement;
  assert.match(column.textContent as string, /waits for the base card/);
  assert.equal(
    (column.textContent as string).match(/story ready to read/g)?.length ?? 0,
    1,
    'said once: by the backlog card, which has no Open story button',
  );
  assert.ok(
    $('[data-card="w-story"] .ou-board-open'),
    'an On hold card keeps its Open story button',
  );
  assert.match(
    ($('[data-card="backlog:bl_held"]') as HTMLElement).textContent as string,
    /story ready to read/,
    'a backlog card has no Open story button, so it says the story is ready',
  );
  answer = () => board();
  await pollNow();
});

test('a claimed Backlog item whose agent is running takes the Working border, and one waiting takes the Waiting border', async () => {
  const claimed = (id: string, column: 'working' | 'waiting') => ({ ...backlog(id), column });
  answer = () => withCards(claimed('bl_run', 'working'), claimed('bl_wait', 'waiting'));
  await pollNow();
  assert.match(cardOf('bl_run').className, /ou-board-c-working/);
  assert.doesNotMatch(cardOf('bl_run').className, /ou-board-c-backlog/);
  assert.match(cardOf('bl_wait').className, /ou-board-c-waiting/);
  assert.match(cardOf('bl_1').className, /ou-board-c-backlog/);
  answer = () => board();
  await pollNow();
});

test('dragging a Backlog card marks where it would land and a drop moves it there', async () => {
  requests.length = 0;
  const first = cardOf('bl_1');
  const dataTransfer = { setData() {}, effectAllowed: '' };
  fire(first, 'dragstart', { dataTransfer });
  await tick();
  assert.ok(first.classList.contains('ou-board-dragging'));
  const list = first.parentElement as HTMLElement;
  // the cards are 100 tall; 250 is the lower half of the third card: after it, the bottom of the lane
  const over = fire(list, 'dragover', { clientY: 250 });
  await tick();
  assert.ok(over.defaultPrevented, 'a drop is allowed here');
  assert.ok(cardOf('bl_3').classList.contains('ou-board-drop-after'));
  // a poll in the middle of the drag brings a changed board (the other two cards swapped): the drag and its marks stay
  const second = cardOf('bl_2');
  answer = () => withOrder('bl_1', 'bl_3', 'bl_2');
  await pollNow();
  assert.deepEqual(
    order().slice(0, 3),
    ['bl_1', 'bl_3', 'bl_2'],
    'the poll’s order is on the page',
  );
  assert.ok(cardOf('bl_1') === first && first.classList.contains('ou-board-dragging'));
  assert.ok(cardOf('bl_2') === second, 'the moved card is the same node');
  assert.ok(cardOf('bl_3').classList.contains('ou-board-drop-after'));
  // the upper half of the second card: before it, which is where the card already is, so no slot
  const none = fire(list, 'dragover', { clientY: 120 });
  await tick();
  assert.ok(none.defaultPrevented === false, 'no drop on the card’s own place');
  assert.equal(all('.ou-board-drop-before, .ou-board-drop-after').length, 0);
  fire(list, 'dragover', { clientY: 250 });
  await tick();
  assert.ok(
    cardOf('bl_2').classList.contains('ou-board-drop-after'),
    'the line is on the new last card',
  );
  fire(list, 'drop', { clientY: 250 });
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/move')[0].body, { id: 'bl_1', edge: 'bottom' });
  answer = () => board();
  await pollNow();
  fire(first, 'dragend');
  await tick();
  assert.ok(!first.classList.contains('ou-board-dragging'));
  assert.equal(all('.ou-board-drop-before, .ou-board-drop-after').length, 0);
});

test('the drop line goes when the pointer leaves the lane’s list, and stays while it moves inside it', async () => {
  const first = cardOf('bl_1');
  fire(first, 'dragstart', { dataTransfer: { setData() {}, effectAllowed: '' } });
  await tick();
  const list = first.parentElement as HTMLElement;
  fire(list, 'dragover', { clientY: 250 });
  await tick();
  assert.equal(all('.ou-board-drop-after').length, 1);
  fire(list, 'dragleave', { relatedTarget: cardOf('bl_2') });
  await tick();
  assert.equal(all('.ou-board-drop-after').length, 1, 'onto one of its own cards: the line stays');
  fire(list, 'dragleave', { relatedTarget: $('.ou-board-head') });
  await tick();
  assert.equal(
    all('.ou-board-drop-before, .ou-board-drop-after').length,
    0,
    'onto a heading: gone',
  );
  fire(first, 'dragend');
  await tick();
});

test('a drag only drops in its own lane', async () => {
  requests.length = 0;
  const dataTransfer = { setData() {}, effectAllowed: '' };
  fire(cardOf('bl_1'), 'dragstart', { dataTransfer });
  await tick();
  const other = fire(cardOf('bl_9').parentElement as Element, 'dragover', { clientY: 10 });
  assert.equal(other.defaultPrevented, false);
  fire(cardOf('bl_9').parentElement as Element, 'drop', { clientY: 10 });
  await tick();
  assert.deepEqual(requests, []);
  fire(cardOf('bl_1'), 'dragend');
  await tick();
});

test('Alt+Down on a focused Backlog card moves it down its lane', async () => {
  requests.length = 0;
  fire(cardOf('bl_1'), 'keydown', { key: 'ArrowDown', altKey: true });
  await tick();
  await tick();
  assert.deepEqual(sentTo('/api/board/backlog/move')[0].body, { id: 'bl_1', before: 'bl_3' });
  requests.length = 0;
  fire(cardOf('bl_1'), 'keydown', { key: 'ArrowUp', altKey: true });
  await tick();
  assert.deepEqual(requests, [], 'the first card has nowhere to go up');
  fire(cardOf('bl_1'), 'keydown', { key: 'ArrowDown' });
  await tick();
  assert.deepEqual(requests, [], 'a plain arrow is not a move');
});

test('Alt+Down keeps the keyboard on the card through the move, even when a poll lands before the move is done', async () => {
  requests.length = 0;
  const card1 = cardOf('bl_1');
  card1.focus();
  let release = () => {};
  held.set('/api/board/backlog/move', new Promise<void>((resolve) => (release = resolve)));
  fire(card1, 'keydown', { key: 'ArrowDown', altKey: true });
  await tick();
  assert.equal(sentTo('/api/board/backlog/move').length, 1, 'the move is out');
  // a poll lands while it is out: the board is as it was, and it must not use the restore up
  await pollNow();
  assert.deepEqual(order().slice(0, 3), ['bl_1', 'bl_2', 'bl_3']);
  // the bridge moves it, and the move's own redraw puts the card in its new place (a keyed reorder drops the focus)
  answer = () => withOrder('bl_2', 'bl_1', 'bl_3');
  release();
  await idle();
  held.clear();
  assert.deepEqual(order().slice(0, 3), ['bl_2', 'bl_1', 'bl_3']);
  assert.ok(document.activeElement === cardOf('bl_1'), 'the moved card has the focus');
  // and again, with the keyboard still on it
  requests.length = 0;
  answer = () => withOrder('bl_2', 'bl_3', 'bl_1');
  fire(cardOf('bl_1'), 'keydown', { key: 'ArrowDown', altKey: true });
  await idle();
  assert.equal(sentTo('/api/board/backlog/move').length, 1);
  assert.ok(document.activeElement === cardOf('bl_1'), 'repeated moves keep it');
  answer = () => board();
  await pollNow();
});

test('a repo heading folds its cards, and the fold is remembered', async () => {
  const toggle = $('[data-lane-toggle="backlog/widgets"]') as HTMLElement;
  await click(toggle);
  assert.equal(
    order().filter((id) => id !== 'bl_9').length,
    0,
    'the widgets cards are folded away',
  );
  assert.ok(cardOf('bl_9'), 'the other lane is not');
  assert.equal(saved.get('ou-board-collapsed-lanes'), '["backlog/widgets"]');
  assert.match(
    $('[data-lane-toggle="backlog/widgets"] .ou-board-lane-count')?.textContent as string,
    /3/,
  );
  await click($('[data-lane-toggle="backlog/widgets"]'));
  assert.equal(order().length, 4);
  assert.equal(saved.get('ou-board-collapsed-lanes'), '[]');
});

test('the repo filter narrows the whole board to one lane, and is remembered', async () => {
  await click($('[data-board-filter]'));
  const items = [...document.querySelectorAll('.ou-menu-item')] as HTMLElement[];
  assert.deepEqual(
    items.map((one) => one.querySelector('.ou-menu-label')?.textContent),
    ['All', 'widgets', 'gadgets'],
  );
  await click(items[2]);
  assert.match($('[data-board-filter]')?.textContent as string, /Repo: gadgets/);
  assert.deepEqual(order(), ['bl_9']);
  assert.equal(
    $('.ou-board-trees-lane')?.querySelectorAll('.ou-board-tree').length,
    0,
    'the lane’s worktrees are filtered too',
  );
  assert.doesNotMatch(
    $('.ou-board-trees-lane .ou-board-head')?.textContent as string,
    /can be cleaned up/,
    'and the header counts only the lane’s removable ones',
  );
  assert.equal(saved.get('ou-board-filter'), 'gadgets');
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  assert.equal(order().length, 4);
  assert.match(
    $('.ou-board-trees-lane .ou-board-head')?.textContent as string,
    /1 can be cleaned up/,
  );
  assert.equal(saved.get('ou-board-filter'), '');
});

test('the repo filter ignores case: a worktree spelled everfi/x is listed and counted under a lane keyed EverFi/x', async () => {
  const world = board();
  world.lanes[1] = { key: 'EverFi/x', name: 'x', cards: [card({ id: 'x-1', lane: 'EverFi/x' })] };
  world.worktrees = {
    ...(world.worktrees as NonNullable<BoardData['worktrees']>),
    items: [{ ...tree, lane: 'everfi/x', lane_label: 'x' }],
  };
  answer = () => world;
  await pollNow();
  await click($('[data-board-filter]'));
  await click([...document.querySelectorAll('.ou-menu-item')][2] as HTMLElement);
  assert.equal($('.ou-board-trees-lane')?.querySelectorAll('.ou-board-tree').length, 1);
  assert.match(
    $('.ou-board-trees-lane .ou-board-head')?.textContent as string,
    /1 can be cleaned up/,
  );
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  answer = () => board();
  await pollNow();
});

test('the Worktrees header counts what the lane lists, with the ones on cards apart, under any filter', async () => {
  const head = () => $('.ou-board-trees-lane .ou-board-head')?.textContent as string;
  const listed = () => $('.ou-board-trees-lane')?.querySelectorAll('.ou-board-tree').length;
  const world = board();
  const onCards = card({ id: 'w-2', title: 'Has trees', worktrees: [tree, tree] });
  world.lanes[0].cards.push(onCards);
  world.lanes[1].cards.push(card({ id: 'g-2', lane: 'gadgets', worktrees: [tree] }));
  const gadgetsTree = {
    ...tree,
    path: '/work/g1',
    name: 'g1',
    lane: 'gadgets',
    removable: false,
    keep: ['dirty'],
    size_kb: 5,
  };
  world.worktrees = {
    at: null,
    scanning: false,
    total: 6,
    on_cards: 3,
    removable: 1,
    size_kb: 15,
    items: [tree, gadgetsTree, { ...gadgetsTree, path: '/work/g2', name: 'g2' }],
    prunable: [],
  };
  answer = () => world;
  await pollNow();
  assert.equal(listed(), 3);
  assert.match(head(), /Worktrees 3 1 can be cleaned up · 3 more on cards · 15K Hide/);
  assert.doesNotMatch(head(), /listed/);
  assert.doesNotMatch(head(), /on this Mac/);
  await click($('[data-board-filter]'));
  await click([...document.querySelectorAll('.ou-menu-item')][2] as HTMLElement);
  assert.equal(listed(), 2);
  assert.match(head(), /Worktrees 2 1 more on cards/);
  assert.doesNotMatch(head(), /listed/);
  assert.doesNotMatch(head(), /can be cleaned up/);
  await click($('[data-board-filter]'));
  await click([...document.querySelectorAll('.ou-menu-item')][1] as HTMLElement);
  assert.equal(listed(), 1);
  assert.match(head(), /1 can be cleaned up · 2 more on cards/);
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  answer = () => board();
  await pollNow();
});

test('the Idle lane’s Hide and Show fold its row, and the choice is remembered', async () => {
  assert.ok($('.ou-board-c-idle .ou-board-idle-row'), 'open to begin with');
  await click($('[data-idle-toggle]'));
  assert.equal($('.ou-board-c-idle .ou-board-idle-row'), null);
  assert.equal($('[data-idle-toggle]')?.getAttribute('aria-expanded'), 'false');
  assert.equal(saved.get('ou-board-idle-open'), 'false');
  await pollNow();
  assert.equal($('.ou-board-c-idle .ou-board-idle-row'), null, 'a poll keeps it folded');
  await click($('[data-idle-toggle]'));
  assert.ok($('.ou-board-c-idle .ou-board-idle-row'));
  assert.equal(saved.get('ou-board-idle-open'), 'true');
});

test('too narrow for This Mac and GitHub side by side: two tabs, one group shown, the choice remembered, the other kept', async () => {
  const shown = () =>
    all('.ou-board-group')
      .filter((one) => !one.hasAttribute('hidden'))
      .map((one) => one.getAttribute('aria-labelledby'));
  assert.equal($('[role="tablist"]'), null, 'wide: no tabs');
  assert.equal(all('.ou-board-group').length, 2, 'wide: both groups side by side');
  assert.deepEqual(shown(), [null, null]);

  try {
    await resizeTo(NARROW);
    const tabs = all('[role="tab"]');
    assert.deepEqual(
      tabs.map((one) => one.textContent),
      ['On this Mac', 'On GitHub'],
    );
    assert.deepEqual(
      tabs.map((one) => one.getAttribute('aria-selected')),
      ['true', 'false'],
      'This Mac is the first choice',
    );
    assert.deepEqual(shown(), ['ou-board-tab-local']);
    assert.equal(all('.ou-board-group').length, 2, 'the other group stays drawn, hidden');
    for (const tab of tabs) {
      const panel = document.getElementById(tab.getAttribute('aria-controls') as string);
      assert.equal(panel?.getAttribute('aria-labelledby'), tab.id, 'each tab names a real panel');
      assert.equal(panel?.getAttribute('tabindex'), '0');
    }

    // text typed into the Add panel (in the This Mac group) survives a visit to the GitHub tab
    await click($('[data-backlog-add-open]'));
    const title = $('[data-backlog-title]') as HTMLInputElement;
    title.value = 'half typed';
    await click(tabs[1]);
    assert.deepEqual(shown(), ['ou-board-tab-github']);
    assert.equal(saved.get('ou-board-tab'), 'github');
    assert.deepEqual(
      all('[role="tab"]').map((one) => one.getAttribute('tabindex')),
      ['-1', '0'],
      'one tab stop, on the chosen tab',
    );
    await click(all('[role="tab"]')[0]);
    assert.ok($('[data-backlog-title]') === title, 'the same input');
    assert.equal(title.value, 'half typed');
    await click($('[data-backlog-cancel]'));

    // the arrow keys move between the tabs, and the focus goes with them
    fire($('[role="tablist"]') as HTMLElement, 'keydown', { key: 'ArrowRight' });
    await tick();
    assert.deepEqual(shown(), ['ou-board-tab-github']);
    assert.ok(document.activeElement === $('#ou-board-tab-github'), 'the focus follows');
    fire($('[role="tablist"]') as HTMLElement, 'keydown', { key: 'ArrowLeft' });
    await tick();
    assert.deepEqual(shown(), ['ou-board-tab-local']);
    assert.equal(saved.get('ou-board-tab'), 'local');
    fire($('[role="tablist"]') as HTMLElement, 'keydown', { key: 'End' });
    await tick();
    assert.deepEqual(shown(), ['ou-board-tab-github']);

    await pollNow();
    assert.deepEqual(shown(), ['ou-board-tab-github'], 'a poll keeps the tab');
    await resizeTo(WIDE);
    assert.equal($('[role="tablist"]'), null, 'wide again: no tabs');
    assert.deepEqual(shown(), [null, null], 'wide again: both groups');

    // the room the columns need grows with the optional ones: Agent checks, Ready to ship and Error are 222px each
    await resizeTo(1700);
    assert.equal($('[role="tablist"]'), null, '1700px holds the seven columns');
    answer = () => withCards(card({ id: 'ck-1', column: 'checks' }));
    await pollNow();
    assert.ok($('[role="tablist"]'), '1700px does not hold eight');
  } finally {
    await resizeTo(WIDE);
    answer = () => board();
    await pollNow();
    saved.delete('ou-board-tab');
  }
});

test('the Tabs button in the header puts the two tabs on a wide board, and the choice is remembered', async () => {
  const shown = () =>
    all('.ou-board-group')
      .filter((one) => !one.hasAttribute('hidden'))
      .map((one) => one.getAttribute('aria-labelledby'));
  const button = () => $('[data-board-tabs]') as HTMLElement;
  assert.equal(room, WIDE);
  assert.equal(button().getAttribute('aria-pressed'), 'false', 'off by default');
  assert.equal($('[role="tablist"]'), null, 'off: the columns side by side');
  assert.deepEqual(shown(), [null, null]);

  try {
    await click(button());
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    assert.equal(saved.get('ou-board-tabs'), 'true');
    assert.ok($('[role="tablist"]'), 'on: the tabs at a wide width');
    assert.equal(shown().length, 1, 'one group shown');
    await click(all('[role="tab"]')[1]);
    assert.deepEqual(shown(), ['ou-board-tab-github']);

    // a narrow page has tabs whatever the button says
    await click(button());
    assert.equal(saved.get('ou-board-tabs'), 'false');
    assert.equal($('[role="tablist"]'), null, 'off again: no tabs');
    await resizeTo(NARROW);
    assert.ok($('[role="tablist"]'), 'narrow: tabs, with the button off');
    await resizeTo(WIDE);
    assert.equal($('[role="tablist"]'), null);
  } finally {
    saved.delete('ou-board-tabs');
    saved.delete('ou-board-tab');
    if (button().getAttribute('aria-pressed') === 'true') {
      await click(button());
    }
  }
});

test('the Worktrees lane folds, and Clean up asks first, then asks the bridge', async () => {
  requests.length = 0;
  sure = false;
  await click($('[data-worktree-clean]'));
  assert.match(confirmed.at(-1) as string, /old-one/);
  assert.deepEqual(requests, []);
  sure = true;
  await click($('[data-worktree-clean]'));
  const sent = sentTo('/api/board/worktree/clean');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { path: '/work/old-one', ack: [], ignored: [] });

  await click($('[data-trees-toggle]'));
  assert.equal($('.ou-board-trees-grid'), null);
  assert.equal(saved.get('ou-board-worktrees-open'), 'false');
  await click($('[data-trees-toggle]'));
  assert.ok($('.ou-board-trees-grid'));
});

const START = {
  last: { id: 'sess-1', name: 'clarifi-f9' },
  candidates: [
    { id: 'sess-1', name: 'clarifi-f9', idle: true },
    { id: 'sess-2', name: 'widgets-2', idle: true },
    { id: 'sess-3', name: 'busy-3', idle: false },
  ],
};
const voiceOff = { voice: null };

test('with voice off the header starts voice in the last session, or in another one from the menu', async () => {
  requests.length = 0;
  held.clear();
  answer = () => board({ ...voiceOff, voice_start: START });
  await pollNow();
  assert.equal($('[data-voice-pause]'), null, 'nothing to pause');
  assert.equal($('[data-voice-stop]'), null);
  assert.match(
    $('[data-voice-start="last"]')?.textContent as string,
    /^Start voice in clarifi-f9$/,
  );
  let release = () => {};
  held.set('/api/board/voice/start', new Promise<void>((resolve) => (release = resolve)));
  await click($('[data-voice-start="last"]'));
  assert.deepEqual(sentTo('/api/board/voice/start')[0].body, { session: 'sess-1' });
  assert.match($('[data-voice-start="last"]')?.textContent as string, /Starting…/);
  assert.ok(
    ([...root.querySelectorAll('.ou-board-voice-controls button')] as HTMLButtonElement[]).every(
      (one) => one.disabled,
    ),
    'every voice button waits while Larmor types and checks',
  );
  release();
  await tick();
  await tick();
  held.clear();
  // the menu lists the sessions at their prompt, the last one ticked, and sends the chosen id
  await click($('[data-voice-start-menu]'));
  assert.deepEqual(
    [...document.querySelectorAll('.ou-menu-label')].map((one) => one.textContent),
    ['clarifi-f9', 'widgets-2'],
  );
  await click(document.querySelectorAll('.ou-menu-item')[1] as HTMLElement);
  assert.deepEqual(sentTo('/api/board/voice/start').at(-1)?.body, { session: 'sess-2' });
});

test('Start voice with the last session busy is off, and the menu still offers the others; with no last session it is a menu', async () => {
  requests.length = 0;
  answer = () =>
    board({
      ...voiceOff,
      voice_start: {
        ...START,
        candidates: START.candidates.map((one) => ({
          ...one,
          idle: one.id !== 'sess-1' && one.idle,
        })),
      },
    });
  await pollNow();
  const main = $('[data-voice-start="last"]') as HTMLButtonElement;
  assert.ok(main.disabled);
  assert.match(main.title, /busy/);
  await click($('[data-voice-start-menu]'));
  assert.deepEqual(
    [...document.querySelectorAll('.ou-menu-label')].map((one) => one.textContent),
    ['widgets-2'],
  );
  await click($('[data-voice-start-menu]'));
  answer = () => board({ ...voiceOff, voice_start: { ...START, last: null } });
  await pollNow();
  assert.equal($('[data-voice-start="last"]'), null);
  assert.equal($('[data-voice-start-menu]'), null);
  assert.match($('[data-voice-start="pick"]')?.textContent as string, /^Start voice ▾$/);
  await click($('[data-voice-start="pick"]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  assert.deepEqual(sentTo('/api/board/voice/start').at(-1)?.body, { session: 'sess-1' });
  answer = () => board();
  await pollNow();
});

test('with voice on the header pauses, resumes and stops it, and a refusal is shown', async () => {
  requests.length = 0;
  answer = () => board({ voice_start: START });
  await pollNow();
  assert.equal($('[data-voice-start="last"]'), null);
  await click($('[data-voice-pause="pause"]'));
  assert.deepEqual(sentTo('/api/board/voice/pause')[0].body, { paused: true });
  answer = () => board({ voice: { ...voice, status: 'paused' }, voice_start: START });
  await pollNow();
  assert.equal($('[data-voice-pause="pause"]'), null);
  assert.equal($('[data-voice-pause="resume"]')?.textContent, 'Resume');
  await click($('[data-voice-stop]'));
  assert.equal(sentTo('/api/board/voice/stop').length, 1);
  // without a Larmor checkout that can run voice_ctl there is no Stop, but Pause still works
  answer = () => board({ voice_start: null });
  await pollNow();
  assert.equal($('[data-voice-stop]'), null);
  assert.ok($('[data-voice-pause="pause"]'));
  answer = () => board();
  await pollNow();
});

test('Resume is in the header while voice is paused', async () => {
  requests.length = 0;
  answer = () => board({ voice: { ...voice, status: 'paused' } });
  await pollNow();
  await click($('[data-voice-pause="resume"]'));
  assert.deepEqual(sentTo('/api/board/voice/pause')[0].body, { paused: false });
  answer = () => board();
  await pollNow();
  assert.equal($('[data-voice-pause="resume"]'), null);
});

test('a pause left with voice off shows Resume next to Start, and Resume asks the bridge', async () => {
  requests.length = 0;
  answer = () => board({ voice: null, voice_paused: true, voice_start: START });
  await pollNow();
  assert.ok($('[data-voice-start="last"]'));
  assert.equal($('[data-voice-pause="pause"]'), null, 'nothing to pause');
  assert.equal($('[data-voice-stop]'), null);
  await click($('[data-voice-pause="resume"]'));
  assert.deepEqual(sentTo('/api/board/voice/pause')[0].body, { paused: false });
  answer = () => board();
  await pollNow();
});

test('with no Larmor (voice and Start both null) the header and page draw no voice controls', async () => {
  requests.length = 0;
  answer = () => board({ voice: null, voice_start: null, voice_paused: false });
  await pollNow();
  assert.equal($('.ou-board-voice'), null, 'no voice tab');
  assert.equal($('[data-voice-pause]'), null);
  assert.equal($('[data-voice-start]'), null);
  assert.equal($('[data-voice-start-menu]'), null);
  assert.equal($('[data-voice-stop]'), null);
  answer = () => board();
  await pollNow();
});

const EDITOR: BoardEditor = {
  lane: 'widgets',
  label: 'widgets',
  title: 'alpha',
  session: 'editor-session-1',
  can_focus: true,
  name: 'editor-widgets',
  slots: 3,
  in_use: 2,
  since: '2026-10-29T10:00:00Z',
  authors: [
    {
      key: 'abcdef01:ou-a',
      name: 'ou-a',
      state: 'running',
      review: false,
      task: 'build a',
      beat: { n: 3, of: 6, step: 'code', note: '' },
    },
    {
      key: 'abcdef01:ou-b',
      name: 'ou-b',
      state: 'plan',
      review: false,
      task: 'build b',
      beat: null,
    },
  ],
};

test('no overall builder count in the header; the editors strip shows each editor with its slots in use and its authors', async () => {
  answer = () => board({ editors: [EDITOR] });
  await pollNow();
  assert.equal($('[data-builders-free]'), null);
  assert.equal($('.ou-local-top [data-editor]'), null, 'not in the top header');
  const row = $('[data-editor="editor-widgets"]') as HTMLElement;
  assert.ok(row, 'the strip is above the columns');
  assert.deepEqual(
    [...document.querySelectorAll('[data-editor], .ou-board-groups')].map((one) =>
      one.hasAttribute('data-editor'),
    ),
    [true, false],
    'the strip comes before the columns',
  );
  assert.match(row.textContent ?? '', /widgets/);
  assert.equal(
    row.querySelector('[data-editor-slots]')?.textContent?.startsWith('2 of 3 slots · 2 authors'),
    true,
  );
  const authors = [...row.querySelectorAll('[data-author]')].map((one) =>
    one.textContent?.replace(/\s+/g, ' ').trim(),
  );
  assert.deepEqual(authors, ['● ou-a 3/6 code', '… ou-b plan ready']);
  assert.ok(row.querySelector('.ou-board-from'), 'a focus link to the editor’s tab');
  // the repo filter narrows it to its lane
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[2] as HTMLElement);
  assert.equal($('[data-editor]'), null);
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[1] as HTMLElement);
  assert.ok($('[data-editor]'));
  await click($('[data-board-filter]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  answer = () => board();
  await pollNow();
  assert.equal(all('[data-editor]').length, 0, 'no editor, no strip');
});

test('an editor with 0 slots reads no new builds, with the authors still working', async () => {
  answer = () => board({ editors: [{ ...EDITOR, slots: 0, in_use: 1 }] });
  await pollNow();
  const text = $('[data-editor-slots]')?.textContent ?? '';
  assert.ok(text.startsWith('no new builds · 1 working · '), text);
  answer = () => board();
  await pollNow();
});

test('an author’s row says which editor controls it', async () => {
  const withEditor = (editor: BoardAgent['editor'], kind: BoardCard['kind'] = 'work') =>
    board({
      lanes: [
        {
          key: 'widgets',
          name: 'widgets',
          cards: [
            card({
              id: 'w-2',
              kind,
              title: 'Building',
              agents: [
                {
                  key: 'abcdef01:ou-a',
                  sid: 'abcdef01',
                  name: 'ou-a',
                  kind: 'author',
                  editor,
                  state: 'running',
                  review: false,
                  status: 'working',
                  task: 'build a',
                  model: null,
                  started_at: null,
                  ended_at: null,
                  outcome: null,
                  stale: false,
                  beat: null,
                  gate: null,
                  notes: null,
                  clears_at: null,
                  summary: null,
                },
              ],
            }),
          ],
        },
      ],
    });
  answer = () =>
    withEditor({
      lane: 'widgets',
      label: 'widgets',
      title: 'alpha',
      session: 'editor-session-1',
      can_focus: true,
    });
  await pollNow();
  assert.match(
    $('[data-card="w-2"] .ou-board-agent-editor')?.textContent ?? '',
    /by Editor · widgets/,
  );
  // an agent's own card already says "from Editor ...": its row does not say it again
  answer = () =>
    withEditor(
      {
        lane: 'widgets',
        label: 'widgets',
        title: 'alpha',
        session: 'editor-session-1',
        can_focus: true,
      },
      'agent',
    );
  await pollNow();
  assert.equal($('[data-card="w-2"] .ou-board-agent-editor'), null);
  answer = () => withEditor(null);
  await pollNow();
  assert.equal($('[data-card="w-2"] .ou-board-agent-editor'), null);
  answer = () => board();
  await pollNow();
});

test('an agent’s line on a card names its model, and says nothing when no model was recorded', async () => {
  const withModel = (model: string | null) =>
    board({
      lanes: [
        {
          key: 'widgets',
          name: 'widgets',
          cards: [
            card({
              id: 'w-3',
              kind: 'work',
              title: 'Building',
              agents: [
                {
                  key: 'abcdef01:ou-m',
                  sid: 'abcdef01',
                  name: 'ou-m',
                  kind: 'author',
                  editor: null,
                  state: 'running',
                  review: false,
                  status: 'working',
                  task: 'build m',
                  model,
                  started_at: null,
                  ended_at: null,
                  outcome: null,
                  stale: false,
                  beat: null,
                  gate: null,
                  notes: null,
                  clears_at: null,
                  summary: null,
                },
              ],
            }),
          ],
        },
      ],
    });
  answer = () => withModel('sonnet');
  await pollNow();
  assert.equal($('[data-card="w-3"] [data-agent-model]')?.textContent, 'sonnet');
  answer = () => withModel(null);
  await pollNow();
  assert.equal($('[data-card="w-3"] [data-agent-model]'), null);
  answer = () => board();
  await pollNow();
});

test('clicks in the panel are the panel’s own: they ask the bridge for nothing', async () => {
  requests.length = 0;
  fire($('.ou-board-voice-tab') as HTMLElement, 'click');
  await tick();
  assert.ok($('.ou-board-voice-panel'), 'the tab opened the panel');
  fire($('.ou-board-voice-close') as HTMLElement, 'click');
  await tick();
  assert.deepEqual(requests, []);
  assert.equal(saved.get('ou-board-voice-open'), 'false');
});

test('one failed poll keeps the last board and a peeked panel; a second in a row shows the error and takes the voice off', async () => {
  answer = () => board({ voice: { ...voice, status: 'paused' } });
  await pollNow();
  fire($('.ou-board-voice-tab') as HTMLElement, 'click');
  await tick();
  assert.ok($('.ou-board-voice-panel'), 'peeking');
  const item = cardOf('bl_1');

  answer = () => new Error('network down');
  await pollNow();
  assert.doesNotMatch(root.textContent as string, /Couldn't load the board/);
  assert.ok($('main.ou-board') && cardOf('bl_1') === item, 'the last good board stays, untouched');
  assert.ok($('header h1'), 'with its header');
  assert.ok($('.ou-board-voice-panel'), 'one failed poll keeps the peek');
  await pollNow();
  assert.match(root.textContent as string, /Couldn't load the board/);
  assert.ok(
    $('.ou-board-voice-panel') === null && $('.ou-board-voice') === null,
    'a second failed poll takes the voice off',
  );

  answer = () => board({ voice: { ...voice, status: 'paused' } });
  await pollNow();
  assert.ok($('.ou-board-voice') !== null, 'the voice is back with the bridge');
  assert.ok($('.ou-board-voice-panel') === null, 'collapsed again, the peek was dropped');
  assert.ok($('main.ou-board'), 'and the board with it');
  assert.doesNotMatch(root.textContent as string, /Couldn't load the board/);
  answer = () => board();
  await pollNow();
});

test('a failed poll does not give back a button that is still waiting on its own call, nor take the Add title’s focus', async () => {
  requests.length = 0;
  answer = () => board({ ...voiceOff, voice_start: START });
  await pollNow();
  let release = () => {};
  held.set('/api/board/voice/start', new Promise<void>((resolve) => (release = resolve)));
  await click($('[data-voice-start="last"]'));
  assert.equal(sentTo('/api/board/voice/start').length, 1);
  await click($('[data-backlog-add-open]'));
  const title = $('[data-backlog-title]') as HTMLInputElement;
  assert.ok(document.activeElement === title);
  title.blur();
  // the bridge stops answering polls long enough to show the error, then comes back
  answer = () => new Error('network down');
  await pollNow();
  await pollNow();
  assert.match(root.textContent as string, /Couldn't load the board/);
  answer = () => board({ ...voiceOff, voice_start: START });
  await pollNow();
  assert.ok(
    ([...root.querySelectorAll('.ou-board-voice-controls button')] as HTMLButtonElement[]).every(
      (one) => one.disabled,
    ),
    'the Start call is still out, so its buttons wait',
  );
  assert.ok($('[data-backlog-add]'), 'the Add panel is still open');
  assert.ok(
    document.activeElement !== $('[data-backlog-title]'),
    'the board coming back does not take the focus',
  );
  await click($('[data-backlog-cancel]'));
  release();
  await idle();
  held.clear();
  assert.ok(
    ([...root.querySelectorAll('.ou-board-voice-controls button')] as HTMLButtonElement[]).every(
      (one) => !one.disabled,
    ),
    'free once the call returns',
  );
  answer = () => board();
  await pollNow();
});

test('a click on a card’s body brings its session forward and says Switching… until it is done; a click on a button does not', async () => {
  requests.length = 0;
  answer = () =>
    withCards(
      card({
        id: 'f-1',
        title: 'Has a tab',
        column: 'waiting',
        focus_session: 'tab-1',
        can_focus: true,
      }),
    );
  await pollNow();
  const target = $('[data-card="f-1"]') as HTMLElement;
  const button = target.querySelector('[data-focus]') as HTMLButtonElement;
  assert.equal(button.textContent, 'Open in iTerm');
  let release = () => {};
  held.set('/api/board/focus', new Promise<void>((resolve) => (release = resolve)));
  await click(target.querySelector('.ou-board-title'));
  assert.deepEqual(sentTo('/api/board/focus')[0].body, { session: 'tab-1' });
  assert.equal(button.textContent, 'Switching…');
  assert.equal(button.disabled, true);
  release();
  await idle();
  held.clear();
  assert.equal(button.textContent, 'Open in iTerm');
  assert.equal(button.disabled, false);
  assert.equal(sentTo('/api/board/focus').length, 1);
  // the button asks once, not twice (its click is not also the card's)
  await click(button);
  assert.equal(sentTo('/api/board/focus').length, 2);
  answer = () => board();
  await pollNow();
});

test('the Blank chip’s menu sends every pick, even while an earlier focus request is still out', async () => {
  requests.length = 0;
  answer = () => ({
    ...board(),
    blank: [
      {
        key: 'widgets',
        name: 'widgets',
        sessions: [
          { id: 'blank-1', title: 'First', can_focus: true, since: null },
          { id: 'blank-2', title: 'Second', can_focus: true, since: null },
        ],
      },
    ],
  });
  await pollNow();
  let release = () => {};
  held.set('/api/board/focus', new Promise<void>((resolve) => (release = resolve)));
  await click($('[data-blank-group="widgets"]'));
  await click(document.querySelectorAll('.ou-menu-item')[0] as HTMLElement);
  await click($('[data-blank-group="widgets"]'));
  await click(document.querySelectorAll('.ou-menu-item')[1] as HTMLElement);
  assert.deepEqual(
    sentTo('/api/board/focus').map((one) => one.body),
    [{ session: 'blank-1' }, { session: 'blank-2' }],
  );
  release();
  await idle();
  held.clear();
  answer = () => board();
  await pollNow();
});

test('Build story and Start and Stop listening ask first, then type into the session or stop the listener', async () => {
  requests.length = 0;
  answer = () =>
    ({
      ...withCards(
        card({
          id: 'b-1',
          title: 'Needs a story',
          column: 'waiting',
          build: { session: 'idle-s', prompt: '/once-upon acme/widgets#4', blocked: null },
        }),
      ),
      listeners: [
        {
          repo: 'acme/widgets',
          active: null,
          last_seen: null,
          candidates: [{ id: 'l-1', title: 'listener one', status: 'idle', since: null }],
        },
        {
          repo: 'acme/gadgets',
          active: {
            consumer: 'c-1',
            session: 'g-s',
            title: 'gadget session',
            can_focus: false,
            state: 'waiting',
            since: null,
            last_handled_at: null,
          },
          last_seen: null,
          candidates: [],
        },
      ],
    }) as BoardData;
  await pollNow();
  sure = false;
  await click($('[data-build="idle-s"]'));
  assert.match(confirmed.at(-1) as string, /\/once-upon acme\/widgets#4/);
  assert.deepEqual(requests, [], 'a no types nothing');
  sure = true;
  await click($('[data-build="idle-s"]'));
  assert.deepEqual(sentTo('/api/board/type')[0].body, {
    kind: 'build',
    session: 'idle-s',
    card: 'b-1',
  });

  requests.length = 0;
  await click($('[data-start-listening="acme/widgets"]'));
  assert.match(confirmed.at(-1) as string, /\/once-upon-listen acme\/widgets/);
  assert.deepEqual(sentTo('/api/board/type')[0].body, {
    kind: 'listen',
    session: 'l-1',
    repo: 'acme/widgets',
  });

  requests.length = 0;
  sure = false;
  await click($('[data-stop-listening="acme/gadgets"]'));
  assert.deepEqual(requests, []);
  sure = true;
  await click($('[data-stop-listening="acme/gadgets"]'));
  assert.deepEqual(sentTo('/api/board/stop-listening'), [
    { method: 'POST', path: '/api/board/stop-listening', body: { repo: 'acme/gadgets' } },
  ]);
  answer = () => board();
  await pollNow();
});

/*
 * The popover menu behind every menu button on the board (the repo filter, the Add panel's repo, Start voice, a Blank chip and
 * Start listening): it opens on its first (or ticked) item with the button saying it is expanded, the arrows move, Escape or Tab
 * closes it and gives the focus back to the button, a click elsewhere or a second click on the button closes it, and a pick closes
 * it, gives the focus back and sends the value.
 */
const menuEl = () => document.querySelector('.ou-menu') as HTMLElement | null;
const menuItems = () => [...document.querySelectorAll('.ou-menu-item')] as HTMLElement[];
const menuLabels = () => menuItems().map((one) => one.querySelector('.ou-menu-label')?.textContent);
const press = (name: string) => fire(document as unknown as Element, 'keydown', { key: name });
const focusedItem = () => menuItems().indexOf(document.activeElement as HTMLElement);

async function menuKeysMove(trigger: () => HTMLElement | null, label: string, labels: string[]) {
  assert.equal(menuEl(), null, 'no menu is open to begin with');
  assert.equal(trigger()?.getAttribute('aria-haspopup'), 'menu');
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'false');
  await click(trigger());
  assert.equal(document.querySelectorAll('.ou-menu').length, 1);
  assert.equal(menuEl()?.getAttribute('role'), 'menu');
  assert.equal(menuEl()?.getAttribute('aria-label'), label);
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(menuLabels(), labels);
  assert.ok(menuItems().every((one) => one.getAttribute('role') === 'menuitem'));
  assert.equal(focusedItem(), 0, 'the first item has the focus');
  press('ArrowDown');
  assert.equal(focusedItem(), labels.length > 1 ? 1 : 0, 'the arrow moves down');
  press('End');
  assert.equal(focusedItem(), labels.length - 1);
  press('ArrowDown');
  assert.equal(focusedItem(), 0, 'and wraps');
  press('ArrowUp');
  assert.equal(focusedItem(), labels.length - 1, 'up from the first wraps to the last');
  press('Home');
  assert.equal(focusedItem(), 0);
}

async function menuKeysClose(trigger: () => HTMLElement | null) {
  // Escape closes it and the button has the focus again
  const escape = press('Escape');
  await tick();
  assert.ok(
    escape.defaultPrevented,
    'the key is marked, so a panel under the menu keeps itself open',
  );
  assert.equal(menuEl(), null);
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'false');
  assert.ok(document.activeElement === trigger(), 'Escape gives the focus back to the button');
  // Tab closes it the same way
  await click(trigger());
  press('Tab');
  await tick();
  assert.equal(menuEl(), null);
  assert.ok(document.activeElement === trigger(), 'Tab gives the focus back too');
}

async function menuPointerCloses(trigger: () => HTMLElement | null, pick: number) {
  // a click elsewhere closes it
  await click(trigger());
  fire(document.body as unknown as Element, 'pointerdown');
  await tick();
  assert.equal(menuEl(), null, 'a click elsewhere closes it');
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'false');
  // a pointer down on the button itself is not "elsewhere": the click that follows closes it
  await click(trigger());
  fire(trigger() as Element, 'pointerdown');
  await tick();
  assert.ok(menuEl(), 'a pointer down on the button leaves it open');
  await click(trigger());
  assert.equal(menuEl(), null, 'a second click on the button closes it');
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'false');
  // a pick closes it, gives the focus back to the button and says the value
  await click(trigger());
  await click(menuItems()[pick]);
  assert.equal(menuEl(), null, 'a pick closes it');
  assert.equal(trigger()?.getAttribute('aria-expanded'), 'false');
  assert.ok(document.activeElement === trigger(), 'and gives the focus back');
}

/** Drives one menu button through everything a menu does, ending with a pick of `pick` (an item's position), which the caller then checks. */
async function menuBehaves(
  trigger: () => HTMLElement | null,
  label: string,
  labels: string[],
  pick: number,
  /** The menu is in a panel that also closes on Escape: a browser runs the menu's key first and the panel sees it marked, which linkedom's listener order can't show, so the keys that close are left to the end. */
  inPanel = false,
) {
  await menuKeysMove(trigger, label, labels);
  if (!inPanel) {
    await menuKeysClose(trigger);
  }
  await menuPointerCloses(trigger, pick);
}

test('the repo filter menu behaves as a menu', async () => {
  await menuBehaves(
    () => $('[data-board-filter]'),
    'Show one repo',
    ['All', 'widgets', 'gadgets'],
    2,
  );
  assert.match($('[data-board-filter]')?.textContent as string, /Repo: gadgets/);
  assert.equal(saved.get('ou-board-filter'), 'gadgets');
  await click($('[data-board-filter]'));
  await click(menuItems()[0]);
  assert.equal(saved.get('ou-board-filter'), '');
});

test('the Add panel’s repo menu behaves as a menu', async () => {
  await click($('[data-backlog-add-open]'));
  // (the repo stays between adds, so start from none)
  await click($('[data-backlog-repo]'));
  await click(menuItems()[0]);
  await menuBehaves(
    () => $('[data-backlog-repo]'),
    'Repo for the new item',
    ['No repo', 'gadgets', 'widgets'],
    2,
    true,
  );
  assert.match($('[data-backlog-repo]')?.textContent as string, /Repo: widgets/);
  await click($('[data-backlog-repo]'));
  const escape = press('Escape');
  await tick();
  assert.ok(
    escape.defaultPrevented,
    'Escape is marked as the menu’s, so the panel keeps itself open',
  );
  assert.equal(menuEl(), null, 'and it closes the menu');
});

test('the voice header’s Start voice menus behave as menus', async () => {
  requests.length = 0;
  answer = () => board({ ...voiceOff, voice_start: START });
  await pollNow();
  await menuBehaves(
    () => $('[data-voice-start-menu]'),
    'Start voice in',
    ['clarifi-f9', 'widgets-2'],
    1,
  );
  assert.deepEqual(sentTo('/api/board/voice/start').at(-1)?.body, { session: 'sess-2' });
  answer = () => board({ ...voiceOff, voice_start: { ...START, last: null } });
  await pollNow();
  await menuBehaves(
    () => $('[data-voice-start="pick"]'),
    'Start voice in',
    ['clarifi-f9', 'widgets-2'],
    0,
  );
  assert.deepEqual(sentTo('/api/board/voice/start').at(-1)?.body, { session: 'sess-1' });
  // with no session at its prompt there is nothing to choose: it says so, and opens no menu
  answer = () =>
    board({
      ...voiceOff,
      voice_start: {
        last: null,
        candidates: START.candidates.map((one) => ({ ...one, idle: false })),
      },
    });
  await pollNow();
  alerts.length = 0;
  await click($('[data-voice-start="pick"]'));
  assert.equal(menuEl(), null);
  assert.match(alerts[0], /no Claude Code session is waiting at its prompt/);
  answer = () => board();
  await pollNow();
});

test('the Blank chip’s menu behaves as a menu', async () => {
  requests.length = 0;
  answer = () => ({
    ...board(),
    blank: [
      {
        key: 'widgets',
        name: 'widgets',
        sessions: [
          { id: 'blank-1', title: 'First', can_focus: true, since: null },
          { id: 'blank-2', title: 'Second', can_focus: true, since: null },
        ],
      },
    ],
  });
  await pollNow();
  await menuBehaves(
    () => $('[data-blank-group="widgets"]'),
    'Blank sessions in widgets',
    ['First', 'Second'],
    1,
  );
  assert.deepEqual(sentTo('/api/board/focus').at(-1)?.body, { session: 'blank-2' });
  answer = () => board();
  await pollNow();
});

test('Start listening, with several idle sessions, is a menu of them; with one it is not', async () => {
  requests.length = 0;
  sure = true;
  const listeners = (candidates: BoardData['listeners'][number]['candidates']) => () =>
    ({
      ...board(),
      listeners: [{ repo: 'acme/widgets', active: null, last_seen: null, candidates }],
    }) as BoardData;
  // nothing to type into: Start listening is off, and the line to run by hand can be copied (with --keep)
  answer = listeners([]);
  await pollNow();
  assert.equal(($('[data-start-listening="acme/widgets"]') as HTMLButtonElement).disabled, true);
  assert.equal(
    $('[data-copy-listen="acme/widgets"]')?.getAttribute('title'),
    'Copy: /once-upon-listen acme/widgets --keep',
  );
  answer = listeners([
    { id: 'l-1', title: 'listener one', status: 'idle', since: null },
    { id: 'l-2', title: 'listener two', status: 'idle', since: null },
  ]);
  await pollNow();
  assert.equal($('[data-copy-listen]'), null, 'a session to type into: nothing to copy');
  await menuBehaves(
    () => $('[data-start-listening="acme/widgets"]'),
    'Sessions in acme/widgets',
    ['listener one', 'listener two'],
    1,
  );
  assert.deepEqual(sentTo('/api/board/type').at(-1)?.body, {
    kind: 'listen',
    session: 'l-2',
    repo: 'acme/widgets',
  });
  answer = listeners([{ id: 'l-1', title: 'listener one', status: 'idle', since: null }]);
  await pollNow();
  assert.equal($('[data-start-listening="acme/widgets"]')?.getAttribute('aria-haspopup'), null);
  await click($('[data-start-listening="acme/widgets"]'));
  assert.equal(menuEl(), null, 'one session is typed into at once, with no menu');
  answer = () => board();
  await pollNow();
});

test('only one menu is open at a time', async () => {
  answer = () => board({ ...voiceOff, voice_start: { ...START, last: null } });
  await pollNow();
  await click($('[data-board-filter]'));
  assert.equal(document.querySelectorAll('.ou-menu').length, 1);
  await click($('[data-voice-start="pick"]'));
  assert.equal(document.querySelectorAll('.ou-menu').length, 1, 'opening another closes the first');
  assert.equal(menuEl()?.getAttribute('aria-label'), 'Start voice in');
  assert.equal($('[data-board-filter]')?.getAttribute('aria-expanded'), 'false');
  assert.equal($('[data-voice-start="pick"]')?.getAttribute('aria-expanded'), 'true');
  press('Escape');
  await tick();
  answer = () => board();
  await pollNow();
});

test('a Ready author’s card: Build story sends its own card, Copy offers the request when it is blocked, Review opens the storyless page', async () => {
  requests.length = 0;
  opened.length = 0;
  const request = (branch: string) =>
    `Build the Once Upon story of the unpushed commits on branch ${branch} in /wt/${branch}`;
  const author = (name: string, branch: string, build: BoardCard['build']) =>
    card({
      id: `agent:aaaaaaaa:${name}`,
      kind: 'agent',
      title: name,
      column: 'ready',
      focus_session: 'launcher',
      can_focus: true,
      review: { branch, path: `/wt/${branch}` },
      build,
    });
  answer = () =>
    withCards(
      author('one', 'one', { session: 'launcher', prompt: request('one'), blocked: null }),
      author('two', 'two', { session: null, prompt: request('two'), blocked: 'session busy' }),
    );
  await pollNow();
  const one = '[data-card="agent:aaaaaaaa:one"]';
  const two = '[data-card="agent:aaaaaaaa:two"]';
  await click($(`${one} [data-build]`));
  assert.match(confirmed.at(-1) as string, /unpushed commits on branch one in \/wt\/one/);
  assert.deepEqual(sentTo('/api/board/type')[0].body, {
    kind: 'build',
    session: 'launcher',
    card: 'agent:aaaaaaaa:one',
  });
  assert.equal($(`${one} [data-copy-build]`), null, 'nothing to copy while it can be typed');
  assert.ok($(`${two} [data-copy-build]`), 'blocked: the request can be copied instead');
  assert.ok(($(`${two} .ou-board-build`) as HTMLButtonElement).disabled);

  await click($(`${two} [data-review]`));
  assert.deepEqual(sentTo('/api/board/review')[0].body, { card: 'agent:aaaaaaaa:two' });
  assert.equal(opened.at(-1), 'http://x/story?k=1');
  answer = () => board();
  await pollNow();
});

test('standing helpers are a row under the Listeners, with the session and the last request, and none when there are none', async () => {
  answer = () =>
    board({
      helpers: [
        {
          name: 'backlog-clerk',
          state: 'waiting',
          session: 'main-session-1',
          title: 'main one',
          can_focus: false,
          last_request_at: new Date(Date.now() - 40 * 60000).toISOString(),
        },
      ],
    });
  await pollNow();
  const row = $('[data-helper="backlog-clerk"]') as HTMLElement;
  assert.match(row.textContent ?? '', /backlog-clerk/);
  assert.match(row.textContent ?? '', /Standing by/);
  assert.match(row.textContent ?? '', /main one/);
  assert.match(row.textContent ?? '', /last request 40m ago/);
  assert.equal(all('.ou-board-listeners h2').at(-1)?.textContent?.startsWith('Helpers'), true);
  answer = () => board();
  await pollNow();
  assert.equal(all('[data-helper]').length, 0);
});

test('Open story asks the bridge for the story link, and the card has no Push or Mark reviewed', async () => {
  requests.length = 0;
  opened.length = 0;
  const story = (id: string, over: Partial<NonNullable<BoardCard['story']>> = {}) => ({
    id,
    kind: 'local' as const,
    url: null,
    reviewed: false,
    unread: false,
    unread_answers: 0,
    approved_at: null,
    ...over,
  });
  answer = () =>
    withCards(
      card({ id: 'r-1', title: 'To review', column: 'ready', story: story('st-ready') }),
      card({
        id: 's-1',
        title: 'To ship',
        column: 'ship',
        story: story('st-ship', { approved_at: '2026-10-29T11:00:00Z' }),
      }),
    );
  await pollNow();
  await click($('[data-open-local="st-ready"]'));
  assert.deepEqual(sentTo('/api/board/open-story')[0].body, { story: 'st-ready' });
  assert.deepEqual(opened, ['http://x/story?k=1']);

  assert.equal($('[data-mark-local]'), null, 'no Mark reviewed on the board');
  assert.equal($('[data-push-local]'), null, 'no Push on the board');
  answer = () => board();
  await pollNow();
});

test('a finished research agent shows its resolution and a copyable notes path, on its own card and inside another card', async () => {
  const notes = '~/Development/ClariFi/notes/research/2026-11-03-options.md';
  const agent = (name: string): BoardAgent => ({
    key: `abcdef01:${name}`,
    sid: 'abcdef01',
    name,
    kind: 'research',
    editor: null,
    state: 'done',
    review: false,
    status: 'done',
    task: 'compare the options',
    model: null,
    started_at: null,
    ended_at: '2026-10-29T11:50:00Z',
    outcome: 'use the second option: it needs no migration',
    stale: false,
    beat: null,
    gate: null,
    notes,
    clears_at: null,
    summary: null,
  });
  const copied: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  try {
    answer = () =>
      withCards(
        card({
          id: 'agent:abcdef01:scout',
          kind: 'agent',
          title: 'scout',
          repo: null,
          column: 'research',
          detail: 'use the second option: it needs no migration',
          agents: [agent('scout')],
        }),
        card({ id: 'work-1', kind: 'work', title: 'a branch', agents: [agent('inside')] }),
      );
    await pollNow();
    for (const id of ['agent:abcdef01:scout', 'work-1']) {
      const one = $(`[data-card="${id}"]`) as HTMLElement;
      assert.equal(
        one.querySelector('[data-agent-detail]')?.textContent,
        'use the second option: it needs no migration',
        `${id}: the resolution`,
      );
      assert.equal(one.querySelectorAll('[data-agent-notes]').length, 1, `${id}: notes once`);
      assert.equal(one.querySelector('[data-agent-notes] code')?.textContent, notes);
    }
    await click($('[data-card="agent:abcdef01:scout"] [data-copy-notes]'));
    assert.deepEqual(copied, [notes], 'Copy puts the whole path on the clipboard');
    assert.equal($('[data-card="agent:abcdef01:scout"] [data-copy-notes]')?.textContent, 'Copied');
  } finally {
    if (clipboard) {
      Object.defineProperty(navigator, 'clipboard', clipboard);
    } else {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
    answer = () => board();
    await pollNow();
  }
});

test('a card folds its finished runs behind one "N finished" control, shown when every run is finished too', async () => {
  const run = (name: string, state: BoardAgent['state'], ended: string | null): BoardAgent => ({
    key: `abcdef01:${name}`,
    sid: 'abcdef01',
    name,
    kind: 'author',
    editor: null,
    state,
    review: false,
    status: state === 'running' ? 'working' : 'done',
    task: null,
    model: null,
    started_at: '2026-10-29T10:00:00Z',
    ended_at: ended,
    outcome: null,
    stale: false,
    beat: null,
    gate: null,
    notes: null,
    clears_at: null,
    summary: null,
  });
  const names = () =>
    all('[data-card="runs-1"] .ou-board-agent strong').map((one) => one.textContent);
  try {
    answer = () =>
      withCards(
        card({
          id: 'runs-1',
          kind: 'work',
          title: 'a branch',
          agents: [
            run('old-1', 'done', '2026-10-29T10:10:00Z'),
            run('live-a', 'running', null),
            run('old-2', 'failed', '2026-10-29T10:20:00Z'),
            run('live-b', 'fixing', null),
            run('old-3', 'stopped', '2026-10-29T10:30:00Z'),
          ],
        }),
      );
    await pollNow();
    assert.deepEqual(names(), ['live-a', 'live-b'], 'only the open runs are listed');
    const fold = $('[data-card="runs-1"] [data-finished-toggle]');
    assert.match(fold?.textContent ?? '', /3 finished/);
    assert.equal(fold?.getAttribute('aria-expanded'), 'false');
    await click(fold);
    assert.deepEqual(
      names(),
      ['old-1', 'live-a', 'old-2', 'live-b', 'old-3'],
      'expanded, all five',
    );
    assert.equal(
      $('[data-card="runs-1"] [data-finished-toggle]')?.getAttribute('aria-expanded'),
      'true',
    );
    await click($('[data-card="runs-1"] [data-finished-toggle]'));
    assert.deepEqual(names(), ['live-a', 'live-b']);

    answer = () =>
      withCards(
        card({
          id: 'runs-1',
          kind: 'work',
          title: 'a branch',
          agents: [
            run('old-1', 'done', '2026-10-29T10:10:00Z'),
            run('old-3', 'stopped', '2026-10-29T10:30:00Z'),
            run('old-2', 'failed', '2026-10-29T10:20:00Z'),
          ],
        }),
      );
    await pollNow();
    assert.deepEqual(names(), ['old-3'], 'with none open, the latest finished run shows');
    assert.match(
      $('[data-card="runs-1"] [data-finished-toggle]')?.textContent ?? '',
      /2 earlier finished/,
    );
    await click($('[data-card="runs-1"] [data-finished-toggle]'));
    assert.deepEqual(names(), ['old-1', 'old-3', 'old-2']);
  } finally {
    answer = () => board();
    await pollNow();
  }
});

test('a finished agent’s card shows its notes and when it leaves, and Finish asks the bridge to clear it', async () => {
  requests.length = 0;
  confirmed.length = 0;
  sure = true;
  const agentCard = (
    name: string,
    state: BoardAgent['state'],
    over: Partial<BoardAgent> = {},
    id = `agent:abcdef01:${name}`,
  ) =>
    card({
      id,
      kind: 'agent',
      title: name,
      repo: null,
      column: 'waiting',
      detail: 'the result',
      parent: 'main-session',
      agents: [
        {
          key: `abcdef01:${name}`,
          sid: 'abcdef01',
          name,
          kind: null,
          editor: null,
          state,
          review: false,
          status: 'done',
          task: null,
          model: null,
          started_at: null,
          ended_at: '2026-10-29T11:50:00Z',
          outcome: 'the result',
          stale: false,
          beat: null,
          gate: null,
          notes: 'notes/research/x.md',
          clears_at: new Date(Date.now() + 20 * 60000 - 5000).toISOString(),
          summary: null,
          ...over,
        },
      ],
    });
  answer = () =>
    withCards(
      agentCard('finished-one', 'done'),
      agentCard('question-one', 'waiting', { clears_at: null }),
      agentCard('built-one', 'waiting', { clears_at: null, held_commit: 'abc1234def5678' }),
      agentCard('working-one', 'running', { clears_at: null, notes: null }),
      agentCard('parked-one', 'waiting', { review: true, clears_at: null }),
      agentCard('odd-one', 'done', {}, 'whatever-the-bridge-calls-it'),
    );
  await pollNow();
  const finished = $('[data-card="agent:abcdef01:finished-one"]') as HTMLElement;
  assert.match(
    finished.querySelector('[data-agent-notes]')?.textContent ?? '',
    /notes\/research\/x\.md/,
  );
  assert.match(finished.querySelector('[data-agent-clears]')?.textContent ?? '', /in 20 min/);
  assert.equal(
    $('[data-card="agent:abcdef01:question-one"] [data-agent-clears]'),
    null,
    'a question has no timer',
  );
  assert.equal(
    $('[data-finish-agent="agent:abcdef01:working-one"]'),
    null,
    'no Finish on a working agent',
  );
  assert.equal(
    $('[data-finish-agent="agent:abcdef01:parked-one"]'),
    null,
    'nor on one parked on your review',
  );

  await click($('[data-finish-agent="agent:abcdef01:finished-one"]'));
  assert.deepEqual(sentTo('/api/board/agent/finish'), [
    {
      method: 'POST',
      path: '/api/board/agent/finish',
      body: { sid: 'abcdef01', name: 'finished-one' },
    },
  ]);
  assert.deepEqual(confirmed, [], 'a finished agent is cleared without asking');

  sure = false;
  await click($('[data-finish-agent="agent:abcdef01:question-one"]'));
  assert.equal(sentTo('/api/board/agent/finish').length, 1, 'declined: nothing sent');
  assert.match(confirmed[0], /still waiting on a question/);
  sure = true;
  await click($('[data-finish-agent="agent:abcdef01:question-one"]'));
  assert.deepEqual(sentTo('/api/board/agent/finish')[1].body, {
    sid: 'abcdef01',
    name: 'question-one',
  });

  // a waiting run that built a commit says built, and its Finish confirm names the commit it records
  assert.match($('[data-card="agent:abcdef01:built-one"]')?.textContent ?? '', /built/);
  assert.doesNotMatch($('[data-card="agent:abcdef01:question-one"]')?.textContent ?? '', /built/);
  confirmed.length = 0;
  sure = false;
  await click($('[data-finish-agent="agent:abcdef01:built-one"]'));
  assert.match(confirmed[0], /Finish records abc1234 so a deploy can land the card/);
  sure = true;

  // the sid is the agent's own field, not read out of the card's id
  await click($('[data-finish-agent="whatever-the-bridge-calls-it"]'));
  assert.deepEqual(sentTo('/api/board/agent/finish')[2].body, { sid: 'abcdef01', name: 'odd-one' });
  answer = () => board();
  await pollNow();
});

test('a finished agent’s card says what it did, why it is done, and one meta line, with no agent line repeating it', async () => {
  const finished = card({
    id: 'agent:abcdef01:ou-rename',
    kind: 'agent',
    title: 'ou-rename',
    repo: null,
    column: 'done',
    detail: 'landed at fc59563 (closed 11/4 by sid 989b3246)',
    parent: null,
    since: new Date(Date.now() - 30 * 60000).toISOString(),
    agents: [
      {
        key: 'abcdef01:ou-rename',
        sid: 'abcdef01',
        name: 'ou-rename',
        kind: 'author',
        editor: null,
        state: 'done',
        review: false,
        status: 'done',
        task: 'card bl_x rename builders; plan stop',
        model: null,
        started_at: null,
        ended_at: new Date(Date.now() - 30 * 60000).toISOString(),
        outcome: 'landed at fc59563 (closed 11/4 by sid 989b3246)',
        stale: false,
        beat: null,
        gate: null,
        notes: 'notes/research/x.md',
        clears_at: new Date(Date.now() + 20 * 60000 - 5000).toISOString(),
        summary: { did: 'Rename builders to authors', why: 'landed fc59563' },
      },
    ],
  });
  answer = () => withCards(finished);
  await pollNow();
  const el = $('[data-card="agent:abcdef01:ou-rename"]') as HTMLElement;
  assert.equal(el.querySelector('[data-agent-did]')?.textContent, 'Rename builders to authors');
  assert.equal(el.querySelector('[data-agent-why]')?.textContent, 'landed fc59563');
  assert.equal(
    el.querySelector('[data-agent-meta]')?.textContent,
    'session ended · 30m ago · leaves in 20 min',
  );
  assert.equal(
    el.querySelector('.ou-board-agent'),
    null,
    'no agent line repeating name, state and time',
  );
  assert.doesNotMatch(
    el.textContent ?? '',
    /closed 11\/4|its session has ended/,
    'no free-text outcome',
  );
  assert.ok(!el.querySelector('[data-agent-notes]'), 'the notes path is behind a fold');
  await click(el.querySelector('[data-notes-toggle]'));
  assert.match(el.querySelector('[data-agent-notes]')?.textContent ?? '', /notes\/research\/x\.md/);
  assert.match(
    el.getAttribute('title') ?? '',
    /closed 11\/4 by sid 989b3246/,
    'the outcome on hover',
  );
  assert.ok(el.querySelector('[data-finish-agent="agent:abcdef01:ou-rename"]'), 'Finish stays');

  // no did line: only the why
  answer = () =>
    withCards({
      ...finished,
      agents: [{ ...finished.agents[0], summary: { did: null, why: 'done' } }],
    });
  await pollNow();
  const bare = $('[data-card="agent:abcdef01:ou-rename"]') as HTMLElement;
  assert.equal(bare.querySelector('[data-agent-did]'), null);
  assert.equal(bare.querySelector('[data-agent-why]')?.textContent, 'done');
  answer = () => board();
  await pollNow();
});

test('Hide N on their author hides others’ PRs with nothing on you, and the choice is remembered', async () => {
  const theirs = card({
    id: 'p-1',
    title: 'Their PR',
    column: 'pr_open',
    pr: {
      number: 7,
      url: 'https://github.com/acme/widgets/pull/7',
      title: 'Their PR',
      state: 'open',
      draft: false,
      branch: 'their/branch',
      author: 'sam',
      mine: false,
      review_requested: false,
      approvals: 0,
      required: null,
      review: null,
      checks: null,
      merge: null,
      merged_at: null,
      unresolved: 0,
      viewer_at: null,
      others_at: null,
    },
  });
  answer = () => withCards(theirs);
  await pollNow();
  assert.ok($('[data-card="p-1"]'));
  const toggle = $('[data-on-author-toggle]') as HTMLElement;
  assert.match(toggle.textContent as string, /Hide 1 on their author/);
  await click(toggle);
  assert.equal($('[data-card="p-1"]'), null, 'the card is hidden');
  assert.match($('[data-on-author-toggle]')?.textContent as string, /Show 1 on their author/);
  assert.equal(saved.get('ou-board-hide-on-author'), 'true');
  await pollNow();
  assert.equal($('[data-card="p-1"]'), null, 'a poll keeps it hidden');
  await click($('[data-on-author-toggle]'));
  assert.ok($('[data-card="p-1"]'));
  assert.equal(saved.get('ou-board-hide-on-author'), 'false');
  answer = () => board();
  await pollNow();
});

test('with no key the page says how to connect, and fills in once the bridge answers', async () => {
  refuse = 401;
  await pollNow();
  assert.ok($('main.ou-board'), 'one refusal keeps the last board');
  await pollNow();
  assert.ok($('.ou-not-connected'), 'two in a row show the Not connected page');
  assert.match($('.ou-not-connected h1')?.textContent as string, /Not connected yet/);
  assert.match($('.ou-not-connected')?.textContent as string, /once-upon serve/);
  assert.equal($('header h1'), null);
  refuse = 0;
  await pollNow();
  assert.equal($('.ou-not-connected'), null);
  assert.ok($('main.ou-board'), 'the board is back');
});

test('the remembered settings are read back when the page loads', async () => {
  const world = withCards(
    card({
      id: 'p-2',
      column: 'pr_open',
      title: 'Their PR',
      pr: {
        number: 8,
        url: 'https://github.com/acme/widgets/pull/8',
        title: 'Their PR',
        state: 'open',
        draft: false,
        branch: 'x',
        author: 'sam',
        mine: false,
        review_requested: false,
        approvals: 0,
        required: null,
        review: null,
        checks: null,
        merge: null,
        merged_at: null,
        unresolved: 0,
        viewer_at: null,
        others_at: null,
      },
    }),
  );
  answer = () => world;
  saved.set('ou-board-filter', 'widgets');
  saved.set('ou-board-idle-open', 'false');
  saved.set('ou-board-worktrees-open', 'false');
  saved.set('ou-board-hide-on-author', 'true');
  saved.set('ou-board-collapsed-lanes', '["backlog/widgets"]');
  // a fresh load: the old page's tree comes down and a new copy of the page starts
  render(null, root);
  const again = '../public/board.ts?reload';
  await import(again);
  await idle();
  assert.match($('[data-board-filter]')?.textContent as string, /Repo: widgets/);
  assert.equal($('[data-idle-toggle]')?.getAttribute('aria-expanded'), 'false');
  assert.equal($('.ou-board-trees-grid'), null, 'Worktrees folded');
  assert.equal($('[data-card="p-2"]'), null, 'their PR hidden');
  assert.match($('[data-on-author-toggle]')?.textContent as string, /Show 1 on their author/);
  assert.equal(
    $('[data-lane-toggle="backlog/widgets"]')?.getAttribute('aria-expanded'),
    'false',
    'the widgets Backlog heading is folded',
  );
  assert.equal(order().length, 0);

  // leave nothing saved and a fresh page behind: the tests after this one read the default page
  for (const key of [
    'ou-board-filter',
    'ou-board-idle-open',
    'ou-board-worktrees-open',
    'ou-board-hide-on-author',
    'ou-board-collapsed-lanes',
  ]) {
    saved.delete(key);
  }
  answer = () => board();
  render(null, root);
  const fresh = '../public/board.ts?fresh';
  await import(fresh);
  await idle();
  await pollNow();
});

test('a page that loads already narrow starts with the tabs, and the saved tab', async () => {
  saved.set('ou-board-tab', 'github');
  render(null, root);
  try {
    room = NARROW;
    const again = '../public/board.ts?narrow';
    await import(again);
    await idle();
    assert.ok($('[role="tablist"]'), 'the tabs are there from the first draw');
    assert.deepEqual(
      all('.ou-board-group')
        .filter((one) => !one.hasAttribute('hidden'))
        .map((one) => one.getAttribute('aria-labelledby')),
      ['ou-board-tab-github'],
    );
  } finally {
    room = WIDE;
    saved.delete('ou-board-tab');
  }
});

test('a wide page that loads with the Tabs button remembered on starts with the tabs', async () => {
  saved.set('ou-board-tabs', 'true');
  render(null, root);
  try {
    room = WIDE;
    const again = '../public/board.ts?tabs';
    await import(again);
    await idle();
    assert.ok($('[role="tablist"]'), 'the tabs are there from the first draw');
    assert.equal(($('[data-board-tabs]') as HTMLElement).getAttribute('aria-pressed'), 'true');
  } finally {
    saved.delete('ou-board-tabs');
  }
});

test('card display rules: one age, no column restated, no all-green PR chips, one line a fact, finished runs fold (R1-R6)', async () => {
  const pr = {
    number: 9,
    url: 'https://github.com/acme/widgets/pull/9',
    title: 'Add',
    state: 'open',
    draft: false,
    branch: 'feat/x',
    author: 'octocat',
    mine: true,
    review_requested: false,
    approvals: 2,
    required: 2,
    review: null,
    checks: 'success',
    merge: null,
    merged_at: null,
    unresolved: 0,
    viewer_at: null,
    others_at: null,
  } as const;
  const story = {
    id: 'st-1',
    kind: 'local',
    url: null,
    reviewed: false,
    unread: false,
    unread_answers: 0,
    approved_at: '2026-10-29T11:00:00Z',
  } as const;
  const since = new Date(Date.now() - 3 * 3600000).toISOString();
  const text = (id: string) => ($(`[data-card="${id}"]`) as HTMLElement).textContent as string;
  const ages = (id: string) => text(id).match(/\d+h/g)?.length ?? 0;
  try {
    answer = () =>
      withCards(
        card({
          id: 'r-green',
          column: 'ship',
          pr,
          story,
          since,
          story_ready: true,
          from_backlog: [{ id: 'bl_1', title: 'Title' }],
          title: 'Title',
        }),
        card({
          id: 'r-red',
          column: 'pr_open',
          pr: { ...pr, checks: 'failure', approvals: 1 },
          since,
        }),
        card({
          id: 'r-sess',
          kind: 'session',
          column: 'working',
          branch: 'feat/s',
          since,
          sessions: [
            {
              id: 's1',
              title: 'one',
              status: 'working',
              branch: 'feat/s',
              since,
              cwd: '/x',
              context: null,
            },
          ] as never,
        }),
        card({
          id: 'r-sess-other',
          kind: 'session',
          column: 'working',
          branch: 'feat/card',
          since,
          sessions: [
            {
              id: 's2',
              title: 'two',
              status: 'working',
              branch: 'main',
              since,
              cwd: '/y',
              context: null,
            },
          ] as never,
        }),
      );
    await pollNow();
    const green = text('r-green');
    assert.doesNotMatch(
      green,
      /Checks passing|approved|Approved, ready to ship|story ready to read/,
    );
    assert.doesNotMatch(green, /from backlog/, 'one item with the card title says nothing more');
    assert.equal(ages('r-green'), 1, 'one age on the meta line');
    assert.match(text('r-red'), /Checks failing/);
    assert.match(text('r-red'), /1\/2 approved/);
    assert.equal((text('r-sess').match(/feat\/s/g) ?? []).length, 1, 'the branch once');
    assert.equal(ages('r-sess'), 1, 'a one-session card shows its age once');
    assert.match(text('r-sess-other'), /working on main/, 'a session on another branch says so');
    assert.doesNotMatch(text('r-sess'), /on feat\/s/, 'one on the card branch does not repeat it');
  } finally {
    answer = () => board();
    await pollNow();
  }
});

test('a card parked in Agent checks or On hold a day shows one age chip beside its title: plain past 24 h, warn past 3 d, from the hold for On hold', async () => {
  const hours = (count: number) => new Date(Date.now() - count * 3_600_000).toISOString();
  const parked = (id: string, column: BoardCard['column'], over: Partial<BoardCard>) =>
    card({ id, title: id, column, ...over });
  answer = () =>
    withCards(
      parked('checks-fresh', 'checks', { since: hours(23) }),
      parked('checks-day', 'checks', { since: hours(25) }),
      parked('checks-old', 'checks', { since: hours(80) }),
      parked('hold-old', 'hold', { since: hours(500), on_hold: { reason: null, at: hours(26) } }),
      parked('hold-fresh', 'hold', { since: hours(500), on_hold: { reason: null, at: hours(20) } }),
      parked('waiting-old', 'waiting', { since: hours(80) }),
    );
  await pollNow();
  const chip = (id: string) => $(`[data-card="${id}"] [data-parked-age]`);
  const metaOf = (id: string) => $(`[data-card="${id}"] .ou-board-meta`)?.textContent ?? '';
  assert.ok(chip('checks-fresh') === null, 'under 24 h: no chip');
  assert.ok(chip('waiting-old') === null, 'other columns: no chip');
  assert.ok(chip('hold-fresh') === null, 'a fresh hold does not age from since');
  const holdMeta = metaOf('hold-fresh');
  assert.match(holdMeta, /20h/, 'under a day the meta line reads the hold time');
  assert.doesNotMatch(holdMeta, /20d/, 'not the old since');
  assert.equal(chip('checks-day')?.textContent, '1d');
  assert.equal(chip('checks-day')?.getAttribute('data-parked-age'), 'plain');
  assert.equal(chip('checks-old')?.textContent, '3d');
  assert.equal(chip('checks-old')?.getAttribute('data-parked-age'), 'warn');
  assert.equal(chip('hold-old')?.textContent, '1d', 'On hold ages from on_hold.at');
  assert.doesNotMatch(
    metaOf('hold-old'),
    /\d+[dh]/,
    'past a day the chip is the one age, no meta age',
  );
  assert.ok(metaOf('checks-day').indexOf('1d') === -1, 'the chip is the card’s one age');
  answer = () => board();
  await pollNow();
});

test('parkedAge: 24 h and 3 d are the thresholds, On hold reads on_hold.at, other columns have none', async () => {
  const { parkedAge } = await import('/assets/board/columns/card.ts');
  const now = Date.parse('2026-12-08T12:00:00Z');
  const agoIso = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  assert.ok(parkedAge(card({ column: 'checks', since: agoIso(23.9) }), now) === null);
  assert.deepEqual(parkedAge(card({ column: 'checks', since: agoIso(24) }), now), {
    text: '1d',
    warn: false,
  });
  assert.deepEqual(parkedAge(card({ column: 'checks', since: agoIso(72) }), now), {
    text: '3d',
    warn: true,
  });
  const held = card({
    column: 'hold',
    since: agoIso(300),
    on_hold: { reason: 'x', at: agoIso(5) },
  });
  assert.ok(parkedAge(held, now) === null);
  assert.ok(parkedAge(card({ column: 'waiting', since: agoIso(300) }), now) === null);
});

const storyOf = (kind: 'local' | 'pr', extra: Partial<NonNullable<BoardCard['story']>> = {}) => ({
  id: `st-${kind}`,
  kind,
  url: kind === 'pr' ? 'https://github.com/acme/widgets/pull/7/changes' : null,
  reviewed: false,
  unread: false,
  unread_answers: 0,
  approved_at: null,
  ...extra,
});
const COLUMNS = [
  'working',
  'thinking',
  'checks',
  'hold',
  'waiting',
  'research',
  'ready',
  'ship',
  'pr_open',
  'back',
  'done',
  'idle',
  'error',
] as const;
const toneIn = (column: string, approved: boolean) =>
  column === 'ready' || column === 'error' || (column === 'ship' && approved) ? 'loud' : 'quiet';

for (const column of COLUMNS) {
  for (const approved of column === 'ship' ? [false, true] : [false]) {
    const tone = toneIn(column, approved);
    const approvedAt = approved ? '2026-01-01T00:00:00Z' : null;
    test(`${column}${approved ? ' (approved)' : ''}: a card with a local story and one with a PR story offer Open story (${tone}); no story, or a storyless review, none`, async () => {
      answer = () =>
        withCards(
          card({ id: 'x-local', column, story: storyOf('local', { approved_at: approvedAt }) }),
          card({ id: 'x-pr', column, story: storyOf('pr', { approved_at: approvedAt }) }),
          card({ id: 'x-none', column, story: null }),
          card({
            id: 'x-less',
            column,
            story: storyOf('local', { storyless: true }),
            review: { branch: 'b', path: '/wt/b' },
          }),
        );
      await pollNow();
      for (const id of ['x-local', 'x-pr']) {
        const link = $(`[data-card="${id}"] [data-open-story]`);
        assert.ok(link, `${id} offers Open story`);
        assert.equal(link.getAttribute('data-open-story'), tone, id);
      }
      assert.ok(!$('[data-card="x-none"] [data-open-story]'), 'no story, no link');
      assert.ok(!$('[data-card="x-less"] [data-open-story]'), 'a storyless review, no link');
      answer = () => board();
      await pollNow();
    });
  }
}

for (const column of ['ready', 'error'] as const) {
  test(`${column}: a storyless review the card does not draw Review for (an open PR) still opens, and with an unread answer links the Ask dock`, async () => {
    answer = () =>
      withCards(
        card({ id: 'x-pr', column, story: storyOf('pr', { storyless: true }) }),
        card({
          id: 'x-ans',
          column,
          story: storyOf('pr', { storyless: true, unread_answers: 1 }),
          review: { branch: 'b', path: '/wt/b' },
        }),
      );
    await pollNow();
    assert.equal(
      $('[data-card="x-pr"] [data-open-story]')?.getAttribute('data-open-story'),
      'loud',
    );
    const asked = $('[data-card="x-ans"] [data-open-story]');
    assert.equal(asked?.getAttribute('data-open-story'), 'loud');
    assert.match(asked?.getAttribute('href') ?? '', /#ou-ask$/);
    answer = () => board();
    await pollNow();
  });
}

test('a local story with a PR text shows a quiet PR text in any column: opened, it asks for the draft and copies title and body; a PR story has none', async () => {
  const withDraft = { ...storyOf('local'), pr_draft: true as const };
  answer = () =>
    withCards(
      card({ id: 'p-ready', column: 'ready', story: withDraft }),
      card({ id: 'p-open', column: 'pr_open', story: withDraft }),
      card({ id: 'p-plain', column: 'ready', story: storyOf('local') }),
      card({ id: 'p-pr', column: 'ready', story: { ...storyOf('pr'), pr_draft: true as const } }),
    );
  await pollNow();
  assert.ok($('[data-card="p-open"] [data-pr-text-toggle]'));
  assert.ok($('[data-card="p-ready"] [data-pr-text-toggle]'));
  assert.ok(!$('[data-card="p-plain"] [data-pr-text-toggle]'), 'no draft, no action');
  assert.ok(!$('[data-card="p-pr"] [data-pr-text-toggle]'), 'a PR story has its PR');
  assert.ok(!$('[data-card="p-open"] [data-pr-text-title]'), 'folded until asked');

  prDraftAnswer = { title: 'Fix the tab bounce', body: '## Summary\n\nTabs stay put.' };
  const copied: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  try {
    requests.length = 0;
    await click($('[data-card="p-open"] [data-pr-text-toggle]'));
    await tick();
    assert.ok(requests.some((one) => one.path === '/api/board/pr-draft?story=st-local'));
    await click($('[data-card="p-open"] [data-pr-text-title]'));
    await click($('[data-card="p-open"] [data-pr-text-body]'));
    assert.deepEqual(copied, [prDraftAnswer.title, prDraftAnswer.body]);
    assert.equal(
      sentTo('/api/board/pr-draft?story=st-local').every((one) => one.method === 'GET'),
      true,
    );

    prDraftAnswer = null;
    await click($('[data-card="p-ready"] [data-pr-text-toggle]'));
    await tick();
    assert.match(
      $('[data-card="p-ready"] [data-pr-text-none]')?.textContent ?? '',
      /No PR text yet/,
    );
  } finally {
    if (clipboard) {
      Object.defineProperty(navigator, 'clipboard', clipboard);
    } else {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
    answer = () => board();
    await pollNow();
  }
});

test('a failed read of the PR text says so, offers a way to try again and keeps text already loaded', async () => {
  answer = () =>
    withCards(
      card({
        id: 'p-fail',
        column: 'ready',
        story: { ...storyOf('local'), pr_draft: true as const },
      }),
    );
  await pollNow();
  const toggle = () => $('[data-card="p-fail"] [data-pr-text-toggle]');
  try {
    prDraftFails = true;
    await click(toggle());
    await tick();
    assert.match(
      $('[data-card="p-fail"] [data-pr-text-failed]')?.textContent ?? '',
      /Couldn't read.*reopen/,
    );
    assert.ok(!$('[data-card="p-fail"] [data-pr-text-none]'), 'a failure is not "no PR text"');
    await click(toggle());

    prDraftFails = false;
    prDraftAnswer = { title: 'T1', body: 'B1' };
    await click(toggle());
    await tick();
    assert.ok(!$('[data-card="p-fail"] [data-pr-text-failed]'));
    assert.ok($('[data-card="p-fail"] [data-pr-text-title]'));

    prDraftFails = true;
    await click(toggle());
    await click(toggle());
    await tick();
    assert.ok($('[data-card="p-fail"] [data-pr-text-failed]'));
    assert.equal(($('[data-card="p-fail"] .ou-ui-pr-text-title') as HTMLInputElement).value, 'T1');
  } finally {
    prDraftFails = false;
    prDraftAnswer = null;
    answer = () => board();
    await pollNow();
  }
});

test('a click in the PR text fields on a card that can focus does not raise the session tab', async () => {
  answer = () =>
    withCards(
      card({
        id: 'p-focus',
        column: 'waiting',
        focus_session: 'tab-9',
        can_focus: true,
        story: { ...storyOf('local'), pr_draft: true as const },
      }),
    );
  await pollNow();
  prDraftAnswer = { title: 'T', body: 'B' };
  try {
    await click($('[data-card="p-focus"] [data-pr-text-toggle]'));
    await tick();
    requests.length = 0;
    await click($('[data-card="p-focus"] .ou-ui-pr-text-title'));
    await click($('[data-card="p-focus"] .ou-ui-pr-text-body'));
    assert.equal(sentTo('/api/board/focus').length, 0);
  } finally {
    prDraftAnswer = null;
    answer = () => board();
    await pollNow();
  }
});
