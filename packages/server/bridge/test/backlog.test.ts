import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import {
  claimAt,
  tmp,
  writeJson,
  startBridge,
  runCli,
  registerRuns,
  TOKEN,
  type TestBridge,
} from './helpers.ts';
import {
  BacklogStore,
  backlogCards,
  cardRiddenOn,
  foldBacklog,
  startLine,
} from '@once-upon-a-diff/state/queues/backlog/index';
import { cardPhase } from '@once-upon-a-diff/state/queues/backlog/phase';
import {
  holdsFor,
  releasedBases,
  shippedHours,
  waitsOn,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { Board, noPrWatcher } from '@once-upon-a-diff/board/index';
import { registrySource } from '@once-upon-a-diff/board/sessions/sources';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { boardKey, pageKey, viewKey } from '@once-upon-a-diff/state/records/page-links/page-key';
import type {
  BoardAgent,
  BoardCard,
  BoardData,
  BoardStartedLinks,
} from '@once-upon-a-diff/contracts/types';

type BoardAgentState = BoardAgent['state'];

const open: TestBridge[] = [];
after(() => Promise.all(open.map((bridge) => bridge.close())));

const NOW = Date.parse('2026-10-27T19:00:00Z');

/** A work card, as far as the backlog looks at one. */
const work = (repo: string | null, branch: string, extra: Partial<BoardCard> = {}): BoardCard =>
  ({
    id: `branch:${repo}@${branch}`,
    kind: 'work',
    title: branch,
    repo,
    branch,
    pr: null,
    story: null,
    column: 'working',
    ...extra,
  }) as BoardCard;

test('a started card rides the work card of its PR by number, so a renamed head keeps its card', () => {
  const byBranch = work('acme/widgets', 'feat/old-name');
  const byNumber = work('acme/widgets', 'feat/new-name', {
    pr: { number: 12 } as BoardCard['pr'],
  });
  const attached = { repo: 'acme/widgets', branch: 'feat/old-name', at: '' };
  const item = { attached, pr: 12 };
  assert.equal(cardRiddenOn(item, [byBranch, byNumber]), byNumber);
  assert.equal(cardRiddenOn({ ...item, pr: null }, [byBranch, byNumber]), byBranch);
  assert.equal(
    cardRiddenOn(item, [byBranch]),
    undefined,
    'a PR with no card on the board sits on nothing, not on its attach’s branch',
  );
  assert.equal(
    cardRiddenOn({ attached: { ...attached, repo: 'acme/other' }, pr: 12 }, [byNumber]),
    undefined,
  );
  assert.equal(
    cardRiddenOn({ attached: null, pr: null }, [byBranch]),
    undefined,
    'no attach: no branch name is matched',
  );
});

test('the store appends events and folds them: add, start, drop', () => {
  const home = tmp('backlog-store');
  const store = new BacklogStore(home);
  assert.deepEqual(store.items(), []);
  const added = store.add({
    title: '  Ideas on the board  ',
    note: 'line one\nline two',
    repo: 'acme/widgets',
    by: 'clarifi-f9',
  });
  assert.match(added.id, /^bl_[a-z0-9]+$/);
  assert.equal(added.title, 'Ideas on the board');
  assert.equal(added.note, 'line one\nline two');
  assert.equal(added.added_by, 'clarifi-f9');
  assert.equal(added.state, 'open');
  const second = store.add({ title: 'Second' });
  assert.equal(second.repo, null);
  assert.equal(second.added_by, 'cli');

  const started = store.start(added.id, { branch: 'feat/ideas', by: 'me' });
  assert.equal(started.state, 'started');
  assert.equal(started.branch, 'feat/ideas');
  assert.equal(started.repo, 'acme/widgets', 'the repo stays when start gives none');
  const dropped = store.drop(second.id);
  assert.equal(dropped.state, 'dropped');
  assert.throws(() => store.start(second.id, { branch: 'x' }), /was dropped/);
  assert.throws(() => store.drop('bl_nothere1'), /no backlog item/);

  // the file is events, one a line, and survives a reopen
  const lines = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8').trim().split('\n');
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).op),
    ['add', 'add', 'start', 'drop'],
  );
  assert.deepEqual(
    new BacklogStore(home).items().map((item) => item.state),
    ['started', 'dropped'],
  );
});

test('the store refuses what is not valid, and a folded file skips lines that are not events', () => {
  const store = new BacklogStore(tmp('backlog-invalid'));
  assert.throws(() => store.add({ title: '   ' }), /title is needed/);
  assert.throws(() => store.add({ title: 'x'.repeat(201) }), /longer than 200/);
  assert.throws(() => store.add({ title: 'x', note: 'n'.repeat(5001) }), /longer than 5000/);
  assert.throws(() => store.add({ title: 'x', repo: 'not a repo' }), /repo/);
  assert.throws(() => store.add({ title: 'x', branch: 'a b; rm' }), /branch/);
  assert.equal(store.add({ title: 'a\u0007b\nc' }).title, 'a b c', 'control characters go');
  const item = store.add({ title: 'ok' });
  assert.throws(() => store.start(item.id, { branch: '' }), /branch is needed/);
  assert.throws(() => store.start(item.id, { branch: '../x y' }), /branch/);
  assert.deepEqual(foldBacklog('not json\n{"op":"add","id":"nope","title":"x"}\n\n[]\n'), []);
  // a start or drop for an id that was never added changes nothing
  assert.deepEqual(foldBacklog('{"op":"drop","id":"bl_abcdef12","at":"x"}\n'), []);
});

test('two writers appending in turn lose nothing', () => {
  const home = tmp('backlog-writers');
  const first = new BacklogStore(home);
  const second = new BacklogStore(home);
  for (let i = 0; i < 20; i++) {
    (i % 2 ? first : second).add({ title: `item ${i}` });
  }
  assert.equal(first.items().length, 20);
  assert.equal(second.items().length, 20);
});

test('open items are cards in the Backlog column, in their repo lane; dropped ones are not', () => {
  const home = tmp('backlog-cards');
  const store = new BacklogStore(home);
  const kept = store.add({ title: 'Keep me', note: 'why', repo: 'acme/widgets', by: 'ou-backlog' });
  const loose = store.add({ title: 'No repo' });
  const gone = store.add({ title: 'Gone' });
  store.drop(gone.id);
  const cards = backlogCards(store.items(), [], NOW);
  assert.deepEqual(
    cards.map((card) => [card.title, card.column, card.kind, card.lane]),
    [
      ['Keep me', 'backlog', 'backlog', 'acme/widgets'],
      ['No repo', 'backlog', 'backlog', 'General'],
    ],
  );
  assert.equal(cards[0].detail, 'why');
  assert.equal(cards[0].backlog?.added_by, 'ou-backlog');
  assert.equal(cards[0].since, kept.added_at);
  assert.equal(
    cards[0].backlog?.start_line,
    `once-upon backlog start ${kept.id} --branch <branch>`,
  );
  assert.equal(
    startLine({ id: loose.id, branch: 'b' }),
    `once-upon backlog start ${loose.id} --branch b`,
  );
});

test('a started item rides on its branch’s work card and leaves the column', () => {
  const store = new BacklogStore(tmp('backlog-attach'));
  const item = store.add({ title: 'Backlog column', repo: 'Acme/Widgets' });
  store.start(item.id, { branch: 'stack/6-backlog', repo: 'Acme/Widgets' });
  const bare = work('acme/widgets', 'stack/6-backlog');
  const second = store.add({ title: 'Second one', repo: 'acme/widgets' });
  store.start(second.id, { branch: 'feat/second' });
  const titled = work('acme/widgets', 'feat/second', {
    title: 'A PR title',
    story: { id: 's' } as BoardCard['story'],
  });
  const other = work('acme/widgets', 'something-else');
  const cards = backlogCards(store.items(), [bare, titled, other], NOW);
  assert.deepEqual(cards, [], 'no backlog card: the work card carries it');
  assert.deepEqual(bare.from_backlog, [{ id: item.id, title: 'Backlog column', hold: 'off' }]);
  assert.equal(bare.title, 'Backlog column', 'a card with no PR or story title takes the item’s');
  assert.equal(titled.title, 'A PR title', 'a titled card keeps its own');
  assert.deepEqual(titled.from_backlog, [{ id: second.id, title: 'Second one', hold: 'off' }]);
  assert.equal(other.from_backlog, undefined);
});

test('a drop stands: a start appended after it, by a writer that read first, does not bring the item back', () => {
  const store = new BacklogStore(tmp('backlog-race'));
  const item = store.add({ title: 'Racing' });
  store.drop(item.id);
  appendFileSync(
    store.file,
    JSON.stringify({
      op: 'start',
      id: item.id,
      branch: 'late',
      by: 'cli',
      at: new Date().toISOString(),
    }) + '\n',
  );
  const [folded] = store.items();
  assert.equal(folded.state, 'dropped');
  assert.equal(folded.branch, null);
  assert.equal(folded.started_at, null);
});

test('a session card on the branch counts too, and a work card is preferred when both are there', () => {
  const store = new BacklogStore(tmp('backlog-session-card'));
  const item = store.add({ title: 'Idea', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/idea' });
  const session = work('acme/widgets', 'feat/idea', { kind: 'session', title: 'idea-one' });
  assert.equal(backlogCards(store.items(), [session], NOW).length, 0);
  assert.deepEqual(session.from_backlog, [{ id: item.id, title: 'Idea', hold: 'off' }]);
  assert.equal(session.title, 'idea-one', 'a session card keeps its own title');
  const both = work('acme/widgets', 'feat/idea');
  const other = work('acme/widgets', 'feat/idea', { kind: 'session' });
  backlogCards(store.items(), [other, both], NOW);
  assert.equal(both.from_backlog?.length, 1);
  assert.equal(other.from_backlog, undefined);
});

test('order: adds go to the bottom, a move is relative, and adds, drops and starts in between fold the same', () => {
  const store = new BacklogStore(tmp('backlog-order'));
  const ids = ['a', 'b', 'c', 'd'].map((title) => store.add({ title, repo: 'acme/widgets' }).id);
  const order = () => store.items().map((item) => item.title);
  assert.deepEqual(order(), ['a', 'b', 'c', 'd'], 'new items go at the bottom');
  store.move(ids[3], { before: ids[0] });
  assert.deepEqual(order(), ['d', 'a', 'b', 'c']);
  store.move(ids[0], { edge: 'bottom' });
  assert.deepEqual(order(), ['d', 'b', 'c', 'a']);
  store.move(ids[2], { edge: 'top' });
  assert.deepEqual(order(), ['c', 'd', 'b', 'a']);

  // an add from the CLI lands at the bottom whatever moved; a drop keeps its place but is not shown; a start does not move it
  const late = store.add({ title: 'late' });
  store.drop(ids[3]);
  store.start(ids[1], { branch: 'feat/b' });
  assert.deepEqual(order(), ['c', 'd', 'b', 'a', 'late']);
  assert.deepEqual(
    store.items().map((item) => item.state),
    ['open', 'dropped', 'started', 'open', 'open'],
  );
  // a move names a neighbour, so one made before a later add or drop still lands next to it
  store.move(late.id, { before: ids[1] });
  assert.deepEqual(order(), ['c', 'd', 'late', 'b', 'a']);
  store.move(ids[0], { before: ids[3] }); // before a dropped item: it is still in the order
  assert.deepEqual(order(), ['c', 'a', 'd', 'late', 'b']);
});

test('order: bad moves are refused, and an unknown target in the file leaves the item alone', () => {
  const store = new BacklogStore(tmp('backlog-order-bad'));
  const [first, second] = ['one', 'two'].map((title) => store.add({ title }).id);
  assert.throws(() => store.move(first, { before: first }), /to put it before/);
  assert.throws(() => store.move(first, { before: 'bl_nothere1' }), /to put it before/);
  assert.throws(() => store.move('bl_nothere1', { edge: 'top' }), /no backlog item/);
  assert.throws(() => store.move(first, { edge: 'middle' as 'top' }), /top or bottom/);
  // events that name a gone item or a target never added (a hand edit, or a file from elsewhere) change nothing
  appendFileSync(
    store.file,
    [
      { op: 'move', id: second, before: 'bl_gone1234' },
      { op: 'move', id: 'bl_gone1234', edge: 'top' },
      { op: 'move', id: second, before: second },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n') + '\n',
  );
  assert.deepEqual(
    store.items().map((item) => item.title),
    ['one', 'two'],
  );
});

test('a started item with no work card is a Backlog card at any age; a repo-less one matches a repo-less card', () => {
  const store = new BacklogStore(tmp('backlog-grace'));
  const item = store.add({ title: 'Wrong branch', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/typo' });
  const startedAt = Date.parse(store.items()[0].started_at as string);
  const hour = 3600 * 1000;
  for (const age of [1, 25, 24 * 30]) {
    const shown = backlogCards(store.items(), [], startedAt + age * hour);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].column, 'backlog');
    assert.deepEqual(shown[0].backlog?.started?.branch, 'feat/typo');
  }
  // the work card exists on another repo only: not a match
  assert.equal(backlogCards(store.items(), [work('acme/other', 'feat/typo')], startedAt).length, 1);

  const free = store.add({ title: 'No repo item' });
  store.start(free.id, { branch: 'scratch' });
  const card = work(null, 'scratch');
  assert.equal(backlogCards(store.items(), [card], startedAt).length, 1, 'only the first item');
  assert.deepEqual(card.from_backlog, [{ id: free.id, title: 'No repo item', hold: 'off' }]);
});

/** What `startedLinks` says about an item, as far as the cards look. */
const linked = (extra: Partial<BoardStartedLinks> = {}): BoardStartedLinks => ({
  worktrees: [],
  sessions: [],
  agent: null,
  merged: false,
  merged_at: null,
  active: true,
  ...extra,
});
const agentLink = (state: BoardAgentState, ended_at: string | null = null) =>
  ({
    name: 'hold-speech',
    state,
    beat: null,
    outcome: null,
    ended_at,
  }) as BoardStartedLinks['agent'];

/** What the card's one work run, in that state, gives it (`cardPhase`), in the shape the board hands to `backlogCards`. */
const phaseFor = (
  item: BacklogItem,
  state: BoardAgentState,
  endedAt: string | null,
  nowMs: number,
  passedCritic = true,
  skipsReview = false,
) => {
  const ended = endedAt ? new Date(endedAt) : null;
  const run = {
    kind: 'author',
    state,
    started: new Date(Date.parse(item.started_at ?? item.added_at) || nowMs),
    ended,
    lastEvent: ended ?? new Date(nowMs),
  } as unknown as LedgerAgent;
  // every repo waits for its critic (Waiting, row 5): `passedCritic` adds one that passed, with no findings
  const critic = {
    kind: 'critic',
    state: 'done',
    started: ended,
    ended,
    lastEvent: ended,
    findings: 0,
  } as unknown as LedgerAgent;
  return new Map([
    [
      item.id,
      cardPhase(item, passedCritic ? [run, critic] : [run], nowMs, { skipsReview }) ?? null,
    ],
  ]);
};

test('a started item with a run is one Working card with its agent on it; with a work card on its branch it rides there', () => {
  const store = new BacklogStore(tmp('backlog-agent-fold'));
  const item = store.add({ title: 'Hold a spoken line', repo: 'acme/larmor' });
  store.start(item.id, { branch: 'voice/hold', by: 'hold-speech' });
  const view = {
    key: 'aaaaaaaa:hold-speech',
    name: 'hold-speech',
    state: 'running',
  } as BoardCard['agents'][number];
  const links = new Map([[item.id, linked({ agent: agentLink('running') })]]);
  const views = new Map([[item.id, [view]]]);
  // no card for the agent: the backlog card is the one card, in Working, with the agent in it
  const phases = phaseFor(store.items()[0], 'running', null, NOW);
  const shown = backlogCards(store.items(), [], NOW, { links, views, phases });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Hold a spoken line');
  assert.equal(shown[0].column, 'working');
  assert.deepEqual(shown[0].agents, [view]);
  assert.equal('claim' in (shown[0].backlog ?? {}), false, 'a card carries no claim');
  // a work card on its branch takes the item and the agent, and keeps its own title
  const inside = work('acme/larmor', 'voice/hold', {
    agents: [],
    title: 'A PR title',
    pr: { number: 3 } as never,
  });
  assert.deepEqual(backlogCards(store.items(), [inside], NOW, { links, views, phases }), []);
  assert.equal(inside.title, 'A PR title');
  assert.deepEqual(inside.agents, [view]);
  assert.equal(inside.from_backlog?.length, 1);
  // an agent's card elsewhere is not a link: the card is shown on its own
  const stray = work(null, '', {
    kind: 'agent',
    title: 'hold-speech',
    branch: null,
    agents: [
      {
        key: 'aaaaaaaa:hold-speech',
        name: 'hold-speech',
        state: 'running',
      } as BoardCard['agents'][number],
    ],
  });
  assert.equal(backlogCards(store.items(), [stray], NOW, { links }).length, 1);
});

test('a landed item is Done for an hour from the done event, then off the board; list --all shows it', async () => {
  const home = tmp('backlog-landed');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Shipped by deploy', repo: 'acme/widgets' });
  assert.throws(() => store.done('bl_nothere1'), /no backlog item/);
  store.start(item.id, { branch: 'stack/9-shipped' });
  const landed = store.done(item.id, { sha: 'abc1234', by: 'deploy-local' });
  assert.equal(landed.state, 'started');
  assert.equal(landed.landed_sha, 'abc1234');
  assert.throws(() => store.done(item.id, { sha: 'not a sha' }), /sha/);
  const landedMs = Date.parse(landed.landed_at as string);
  const hour = 3600 * 1000;
  // nothing is linked, and the grace day is long past: a landed item is Done until `board_done_hours` (an hour here) after it landed
  assert.equal(shippedHours(), 1);
  const soon = backlogCards(store.items(), [], landedMs + 0.5 * hour);
  assert.deepEqual(
    soon.map((card) => card.column),
    ['done'],
  );
  assert.equal(soon[0].since, landed.landed_at);
  assert.equal(backlogCards(store.items(), [], landedMs + 2 * hour).length, 0);

  // by id from the CLI; a branch name no longer marks anything (a deploy goes through `backlog land`, landing.test.ts)
  const other = store.add({ title: 'Other', repo: 'acme/widgets' });
  store.start(other.id, { branch: 'stack/10-other' });
  const byBranch = await runCli(home, ['backlog', 'done', '--branch', 'stack/10-other']);
  assert.notEqual(byBranch.code, 0);
  assert.equal(store.items().find((one) => one.id === other.id)?.landed_at, null);
  const cli = await runCli(home, ['backlog', 'done', other.id, '--sha', 'def5678']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /done at def5678: Other/);
  assert.notEqual((await runCli(home, ['backlog', 'done'])).code, 0);
  // started again: new work, so the old landing is forgotten and the item is Working again
  store.start(item.id, { branch: 'stack/12-again' });
  const again = store.items().find((one) => one.id === item.id);
  assert.equal(again?.landed_at, null);
  assert.equal(again?.landed_sha, null);
  store.done(item.id, { sha: 'abc1234' });
  const listed = (await runCli(home, ['backlog', 'list', '--all'])).stdout;
  assert.equal(listed.split('\n').filter((line) => /\tdone\t/.test(line)).length, 2);
  assert.equal(
    JSON.parse(
      readFileSync(path.join(home, 'backlog.jsonl'), 'utf8').trim().split('\n').pop() as string,
    ).op,
    'done',
  );
});

test('a started item with no card is Working until its work ends, then Ready, or Done once it merged, for an hour', () => {
  const store = new BacklogStore(tmp('backlog-columns'));
  const item = store.add({ title: 'Piece of work', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/piece', by: 'builder' });
  const startedAt = Date.parse(store.items()[0].started_at as string);
  const hour = 3600 * 1000;
  const columnOf = (
    links: BoardStartedLinks | undefined,
    now: number,
    run?: [BoardAgentState, string],
  ) => {
    const cards = backlogCards(store.items(), [], now, {
      links: links ? new Map([[item.id, links]]) : new Map(),
      views: new Map(),
      phases: run ? phaseFor(store.items()[0], run[0], run[1], now) : new Map(),
    });
    return cards.map((card) => card.column);
  };
  assert.deepEqual(
    columnOf(undefined, startedAt + hour),
    ['backlog'],
    'no link yet: started, no session, nothing names it: Backlog',
  );
  assert.deepEqual(
    columnOf(linked({ worktrees: [{ path: '/x', name: 'x' }] }), startedAt + 50 * hour),
    ['backlog'],
    'a worktree alone does not make it Working',
  );
  const ended = new Date(startedAt + 2 * hour).toISOString();
  // finished with a branch and not merged: Ready for review (the repo here is not one that skips review)
  assert.deepEqual(
    columnOf(linked({ agent: agentLink('done', ended) }), startedAt + 3 * hour, ['done', ended]),
    ['ready'],
  );
  // stopped: back in Backlog, marked tried; failed: Error
  assert.deepEqual(
    columnOf(linked({ agent: agentLink('stopped', ended) }), startedAt + 3 * hour, [
      'stopped',
      ended,
    ]),
    ['backlog'],
  );
  assert.deepEqual(
    columnOf(linked({ agent: agentLink('failed', ended) }), startedAt + 3 * hour, [
      'failed',
      ended,
    ]),
    ['error'],
  );
  assert.deepEqual(
    columnOf(linked({ agent: agentLink('done', ended) }), startedAt + 27 * hour, ['done', ended]),
    ['ready'],
    'unmerged work stays Ready until it merges, however long ago its agent ended',
  );
  // merged: Done from the merge time
  const mergedAt = new Date(startedAt + 30 * hour).toISOString();
  const merged = linked({ merged: true, merged_at: mergedAt, active: false });
  assert.deepEqual(columnOf(merged, startedAt + 30.5 * hour), ['done']);
  assert.deepEqual(columnOf(merged, startedAt + 32 * hour), []);
  // merged with no time known counts from when it was noticed (the build's now), as everywhere else
  assert.deepEqual(columnOf(linked({ merged: true, active: false }), startedAt + 25 * hour), [
    'done',
  ]);
  // a Done card still carries the item, with what linked
  const [card] = backlogCards(store.items(), [], startedAt + 3 * hour, {
    links: new Map([[item.id, linked({ agent: agentLink('done', ended) })]]),
    views: new Map(),
    phases: phaseFor(store.items()[0], 'done', ended, startedAt + 3 * hour),
  });
  assert.equal(card.backlog?.started?.links?.agent?.state, 'done');
  assert.equal(card.since, ended);
});

test('lanes are keyed by owner/name: two repos of one name are two lanes, a lone repo keeps its short label', async () => {
  const home = tmp('backlog-lane-keys');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-lane-keys-sessions'),
  });
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(NOW),
    repoOf: async () => null,
  });
  board.addBacklog({ title: 'In a', repo: 'a/foo', by: 'board' });
  board.addBacklog({ title: 'In b', repo: 'b/foo', by: 'board' });
  board.addBacklog({ title: 'In widgets', repo: 'acme/widgets', by: 'board' });
  const data = await board.snapshot();
  assert.deepEqual(
    data.lanes.map((lane) => [lane.key, lane.name, lane.cards.map((card) => card.title)]),
    [
      ['a/foo', 'a/foo', ['In a']],
      ['b/foo', 'b/foo', ['In b']],
      ['acme/widgets', 'widgets', ['In widgets']],
    ],
  );
  assert.deepEqual(
    data.lanes.flatMap((lane) => lane.cards.map((card) => card.lane)),
    ['a/foo', 'b/foo', 'acme/widgets'],
  );
});

test('a lane tag moves nothing: the agent keeps its own lane, and the backlog card its repo’s', async () => {
  const home = tmp('backlog-lane-tag');
  registerRuns(home, {
    sid: 'deadbeef',
    name: 'tagged-agent',
    lane: 'foo',
    task: 'tagged task',
    started: '2026-10-27T18:50:00Z',
  });
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-lane-tag-sessions'),
  });
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(NOW),
    repoOf: async () => null,
  });
  board.addBacklog({ title: 'In eric/foo', repo: 'eric/foo', by: 'board' });
  const lanes = (await board.snapshot()).lanes;
  assert.deepEqual(
    lanes.map((lane) => [lane.key, lane.name, lane.cards.map((card) => card.title)]),
    [
      ['eric/foo', 'foo', ['In eric/foo']],
      ['No live session', 'No live session', ['tagged-agent']],
    ],
  );
});

test('the board snapshot has the Backlog column’s cards, and a CLI-added item shows up', async () => {
  const home = tmp('backlog-board');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-board-sessions'),
  });
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(NOW),
    repoOf: async () => null,
  });
  const item = board.addBacklog({ title: 'Later', repo: 'acme/widgets', by: 'board' });
  const data = await board.snapshot();
  const card = data.lanes.flatMap((lane) => lane.cards).find((one) => one.column === 'backlog');
  assert.equal(card?.title, 'Later');
  assert.equal(card?.build, null);
  assert.equal(card?.listening, null);
  assert.deepEqual(
    data.lanes.map((lane) => lane.name),
    ['widgets'],
  );
  board.dropBacklog(item.id, 'board');
  assert.equal((await board.snapshot()).lanes.length, 0, 'the drop drops the kept snapshot');
  // a line another process appended is read on the next snapshot
  appendFileSync(
    path.join(home, 'backlog.jsonl'),
    JSON.stringify({
      op: 'add',
      id: 'bl_zzzzzz1',
      title: 'From the CLI',
      by: 'cli',
      at: new Date(NOW).toISOString(),
    }) + '\n',
  );
  const later = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(NOW),
    repoOf: async () => null,
  });
  const cards = (await later.snapshot()).lanes.flatMap((lane) => lane.cards);
  assert.deepEqual(
    cards.map((one) => [one.title, one.lane]),
    [['From the CLI', 'General']],
  );
});

test('the board key adds and drops; a story’s keys reach nothing of the backlog', async () => {
  const home = tmp('backlog-bridge');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-bridge-sessions'),
  });
  const bridge = await startBridge({ home });
  open.push(bridge);
  const withKey = (key: string) => ({ Authorization: `Bearer ${key}` });
  const board = boardKey(TOKEN);
  const added = await bridge.call<{ id: string }>(
    'POST',
    '/api/board/backlog',
    { title: 'From the page', repo: 'acme/widgets', note: 'n' },
    withKey(board),
  );
  assert.equal(added.status, 200);
  const data = (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey(board))).body;
  const card = data.lanes.flatMap((lane) => lane.cards).find((one) => one.column === 'backlog');
  assert.equal(card?.backlog?.id, added.body.id);
  assert.equal(card?.backlog?.added_by, 'board');

  // reorder: two more items, the second moved before the first
  const second = await bridge.call<{ id: string }>(
    'POST',
    '/api/board/backlog',
    { title: 'Second' },
    withKey(board),
  );
  const lane = async () =>
    (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey(board))).body.lanes
      .find((one) => one.name === 'General')
      ?.cards.map((one) => one.title);
  const first = await bridge.call<{ id: string }>(
    'POST',
    '/api/board/backlog',
    { title: 'First' },
    withKey(board),
  );
  assert.deepEqual(await lane(), ['Second', 'First']);
  const moved = await bridge.call(
    'POST',
    '/api/board/backlog/move',
    { id: first.body.id, before: second.body.id },
    withKey(board),
  );
  assert.equal(moved.status, 200);
  assert.deepEqual(await lane(), ['First', 'Second'], 'the board answers in the new order');
  assert.equal(
    (
      await bridge.call(
        'POST',
        '/api/board/backlog/move',
        { id: first.body.id, edge: 'bottom' },
        withKey(board),
      )
    ).status,
    200,
  );
  assert.deepEqual(await lane(), ['Second', 'First']);
  for (const body of [
    {},
    { id: first.body.id },
    { id: first.body.id, edge: 'middle' },
    { id: first.body.id, before: 'bl_nothere1' },
    { id: 'bl_nothere1', edge: 'top' },
  ]) {
    assert.equal(
      (await bridge.call('POST', '/api/board/backlog/move', body, withKey(board))).status,
      400,
      JSON.stringify(body),
    );
  }

  for (const body of [{}, { title: 'x', repo: 'not a repo' }, { title: 'y'.repeat(300) }]) {
    assert.equal(
      (await bridge.call('POST', '/api/board/backlog', body, withKey(board))).status,
      400,
    );
  }
  assert.equal(
    (await bridge.call('POST', '/api/board/backlog/drop', { id: 'bl_nothere1' }, withKey(board)))
      .status,
    400,
  );
  // links only step down
  for (const key of [pageKey(TOKEN, 'x'), viewKey(TOKEN, 'x'), `${board}x`]) {
    for (const route of [
      '/api/board/backlog',
      '/api/board/backlog/drop',
      '/api/board/backlog/move',
    ]) {
      assert.equal(
        (
          await bridge.call(
            'POST',
            route,
            { title: 't', id: added.body.id, edge: 'top' },
            withKey(key),
          )
        ).status,
        403,
        route,
      );
    }
  }
  const dropped = await bridge.call(
    'POST',
    '/api/board/backlog/drop',
    { id: added.body.id },
    withKey(board),
  );
  assert.equal(dropped.status, 200);
  const after = (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey(board))).body;
  assert.deepEqual(
    after.lanes.flatMap((lane) => lane.cards.map((card) => card.title)),
    ['Second', 'First'],
    'only the dropped one is gone',
  );
});

test('the board key holds a card with a reason and releases it, refused where the CLI refuses', async () => {
  const home = tmp('backlog-bridge-hold');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-bridge-hold-sessions'),
  });
  const bridge = await startBridge({ home });
  open.push(bridge);
  const withKey = (key: string) => ({ Authorization: `Bearer ${key}` });
  const board = boardKey(TOKEN);
  const added = await bridge.call<{ id: string }>(
    'POST',
    '/api/board/backlog',
    { title: 'To pause' },
    withKey(board),
  );
  const hold = (body: object, key = board) =>
    bridge.call('POST', '/api/board/backlog/hold', body, withKey(key));
  const mine = async () =>
    (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey(board))).body.lanes
      .flatMap((lane) => lane.cards)
      .find((one) => one.backlog?.id === added.body.id);
  const holdState = async () => (await mine())?.backlog?.hold;
  assert.equal(await holdState(), 'off', 'holdable');
  assert.equal(
    (await hold({ id: added.body.id, on: true, reason: 'waiting on a vendor' })).status,
    200,
  );
  assert.equal((await mine())?.on_hold?.reason, 'waiting on a vendor');
  assert.equal(await holdState(), 'on');
  assert.match(
    readFileSync(path.join(home, 'backlog.jsonl'), 'utf8'),
    /"op":"hold".*"reason":"waiting on a vendor".*"by":"board"/,
  );
  assert.equal((await hold({ id: added.body.id, on: false })).status, 200);
  assert.equal((await mine())?.on_hold, undefined, 'released');
  assert.equal(await holdState(), 'off');
  for (const body of [
    {},
    { id: added.body.id },
    { id: 'bad id', on: true },
    { id: 'bl_nothere1', on: true },
    { id: added.body.id, on: true, reason: 'x'.repeat(6000) },
  ]) {
    assert.equal((await hold(body)).status, 400, JSON.stringify(body).slice(0, 60));
  }
  for (const key of [pageKey(TOKEN, 'x'), viewKey(TOKEN, 'x')]) {
    assert.equal((await hold({ id: added.body.id, on: true }, key)).status, 403);
  }
  await bridge.call('POST', '/api/board/backlog/drop', { id: added.body.id }, withKey(board));
  assert.equal(
    (await hold({ id: added.body.id, on: true })).status,
    400,
    'a closed card has none to hold, as for the CLI',
  );
});

test('the CLI: add, list, show, start, drop, in-process', async () => {
  const home = tmp('backlog-cli');
  const added = await runCli(home, [
    'backlog',
    'add',
    'Try',
    'the',
    'idea',
    '--repo',
    'acme/widgets',
    '--note',
    'later',
    '--by',
    'clarifi-f9',
  ]);
  assert.equal(added.code, 0, added.stderr);
  const id = /^(bl_[a-z0-9]+) added: Try the idea$/.exec(added.stdout.trim())?.[1] as string;
  assert.ok(id, added.stdout);
  const listed = JSON.parse((await runCli(home, ['backlog', 'list', '--json'])).stdout);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].added_by, 'clarifi-f9');
  assert.equal(listed[0].note, 'later');
  assert.match((await runCli(home, ['backlog', 'list'])).stdout, /Try the idea/);
  assert.equal(JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout).id, id);

  const started = await runCli(home, ['backlog', 'start', id, '--branch', 'feat/idea']);
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, /started on feat\/idea/);
  assert.match((await runCli(home, ['backlog', 'list'])).stdout, /No backlog items/);
  assert.match((await runCli(home, ['backlog', 'list', '--all'])).stdout, /started/);

  // order: a second item goes below, then --top, --before and --bottom move it, and list shows the order
  const second = /^(bl_[a-z0-9]+) added/.exec(
    (await runCli(home, ['backlog', 'add', 'Second', '--repo', ''])).stdout,
  )?.[1] as string;
  const listing = async () =>
    (await runCli(home, ['backlog', 'list', '--all'])).stdout
      .trim()
      .split('\n')
      .map((line) => line.split('\t').slice(0, 2).join(' '));
  assert.deepEqual(await listing(), [`1 ${id}`, `2 ${second}`]);
  assert.match(
    (await runCli(home, ['backlog', 'move', second, '--top'])).stdout,
    /moved to the top/,
  );
  assert.match((await listing())[0], new RegExp(second));
  assert.match(
    (await runCli(home, ['backlog', 'move', second, '--before', id])).stdout,
    /moved before/,
  );
  assert.match((await runCli(home, ['backlog', 'move', id, '--bottom'])).stdout, /to the bottom/);
  assert.match((await listing())[1], new RegExp(id));
  const nowhere = await runCli(home, ['backlog', 'move', id]);
  assert.notEqual(nowhere.code, 0);
  assert.match(nowhere.stderr, /--before ID, --top or --bottom/);

  const bad = await runCli(home, ['backlog', 'start', 'bl_nothere1', '--branch', 'x']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /no backlog item bl_nothere1/);
  const usage = await runCli(home, ['backlog']);
  assert.notEqual(usage.code, 0);
  assert.match(usage.stderr, /usage: once-upon backlog add/);
  const dropped = await runCli(home, ['backlog', 'drop', id]);
  assert.match(dropped.stdout, /dropped/);
});

test('edit changes an open card in place: the CLI, the board key and the board all show the new values', async () => {
  const home = tmp('backlog-edit');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-edit-sessions'),
  });
  const added = await runCli(home, ['backlog', 'add', 'Old title', '--note', 'old note']);
  const id = /^(bl_[a-z0-9]+) added/.exec(added.stdout)?.[1] as string;
  assert.ok(id, added.stdout);

  const edited = await runCli(home, [
    'backlog',
    'edit',
    id,
    '--title',
    'New title',
    '--repo',
    'acme/widgets',
  ]);
  assert.equal(edited.code, 0, edited.stderr);
  assert.match(edited.stdout, /edited: New title/);
  const shown = JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout);
  assert.equal(shown.title, 'New title');
  assert.equal(shown.repo, 'acme/widgets');
  assert.equal(shown.note, 'old note', 'a field not named stays');
  const events = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const edit = events.find((one) => one.op === 'edit');
  assert.deepEqual(Object.keys(edit).sort(), ['at', 'by', 'id', 'op', 'repo', 'title']);

  // an empty value clears the note and the repo; nothing named, or nothing different, is not an event
  assert.equal((await runCli(home, ['backlog', 'edit', id, '--note', '', '--repo', ''])).code, 0);
  const cleared = JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout);
  assert.equal(cleared.note, null);
  assert.equal(cleared.repo, null);
  const nothing = await runCli(home, ['backlog', 'edit', id]);
  assert.notEqual(nothing.code, 0);
  assert.match(nothing.stderr, /--title, --note, --repo or --story/);
  const lines = () =>
    readFileSync(path.join(home, 'backlog.jsonl'), 'utf8').trim().split('\n').length;
  const before = lines();
  assert.equal((await runCli(home, ['backlog', 'edit', id, '--title', 'New title'])).code, 0);
  assert.equal(lines(), before, 'the same title appends nothing');
  const empty = await runCli(home, ['backlog', 'edit', id, '--title', ' ']);
  assert.notEqual(empty.code, 0);
  assert.match(empty.stderr, /a title is needed/);
  const badRepo = await runCli(home, ['backlog', 'edit', id, '--repo', 'not a repo']);
  assert.notEqual(badRepo.code, 0);

  // --story links a story to the card for a repair, `show` lists it and an empty --story clears it
  assert.equal(JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout).story, null);
  const linked = await runCli(home, ['backlog', 'edit', id, '--story', 'my-story_1']);
  assert.equal(linked.code, 0, linked.stderr);
  assert.equal(
    JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout).story,
    'my-story_1',
  );
  const badStory = await runCli(home, ['backlog', 'edit', id, '--story', 'not a story']);
  assert.notEqual(badStory.code, 0);
  assert.equal((await runCli(home, ['backlog', 'edit', id, '--story', ''])).code, 0);
  assert.equal(JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout).story, null);

  // the board's column shows the new values, through the board key's route
  const bridge = await startBridge({ home });
  open.push(bridge);
  const withKey = { Authorization: `Bearer ${boardKey(TOKEN)}` };
  const card = async () =>
    (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey)).body.lanes
      .flatMap((lane) => lane.cards)
      .find((one) => one.backlog?.id === id);
  const posted = await bridge.call(
    'POST',
    '/api/board/backlog/edit',
    { id, title: 'From the board', note: 'new note', repo: 'acme/gadgets' },
    withKey,
  );
  assert.equal(posted.status, 200);
  const shownCard = await card();
  assert.equal(shownCard?.title, 'From the board');
  assert.equal(shownCard?.detail, 'new note');
  assert.equal(shownCard?.repo, 'acme/gadgets');
  assert.equal(shownCard?.lane, 'acme/gadgets');
  assert.equal(shownCard?.column, 'backlog');
  for (const body of [
    {},
    { id: 'bl_nothere1', title: 'x' },
    { id, title: '' },
    { id, repo: 'no no' },
  ]) {
    assert.equal(
      (await bridge.call('POST', '/api/board/backlog/edit', body, withKey)).status,
      400,
      JSON.stringify(body),
    );
  }
  assert.equal(
    (
      await bridge.call(
        'POST',
        '/api/board/backlog/edit',
        { id, title: 'x' },
        { Authorization: `Bearer ${pageKey(TOKEN, 'x')}` },
      )
    ).status,
    403,
  );

  // a dropped or a started item is refused, with the state in the message
  await runCli(home, ['backlog', 'drop', id]);
  const refused = await runCli(home, ['backlog', 'edit', id, '--title', 'Too late']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, new RegExp(`${id} is dropped, only an open card can be edited`));
  assert.equal(
    (await bridge.call('POST', '/api/board/backlog/edit', { id, title: 'Too late' }, withKey))
      .status,
    400,
  );
  const store = new BacklogStore(home);
  const live = store.add({ title: 'Live' });
  store.start(live.id, { branch: 'feat/x' });
  assert.throws(() => store.edit(live.id, { title: 'Nope' }), /is started, only an open card/);
  assert.throws(() => store.edit(live.id, { note: 'Nope' }), /is started, only an open card/);
  assert.throws(() => store.edit(live.id, { repo: 'a/b' }), /is started, only an open card/);
  assert.throws(
    () => store.edit(live.id, { title: 'Nope', story: 'a-story' }),
    /is started, only an open card/,
  );
  // a started card that has not landed takes its story alone, and `show` lists it
  assert.equal(store.edit(live.id, { story: 'a-story' }).story, 'a-story');
  const liveShown = JSON.parse((await runCli(home, ['backlog', 'show', live.id])).stdout);
  assert.equal(liveShown.story, 'a-story');
  assert.equal(liveShown.title, 'Live');
  store.done(live.id);
  assert.throws(() => store.edit(live.id, { title: 'Nope' }), /is done, only an open card/);

  // a reopened card keeps its edits (an edit before the drop is not undone by the reopen)
  const back = store.add({ title: 'Keep', repo: 'acme/widgets' });
  store.edit(back.id, { repo: 'acme/gadgets' });
  store.drop(back.id);
  assert.equal(store.reopen(back.id).repo, 'acme/gadgets');
});

test('an old assign line in the file is skipped by the fold', () => {
  const store = new BacklogStore(tmp('backlog-assign-old'));
  const item = store.add({ title: 'Idea', repo: 'acme/widgets' });
  appendFileSync(
    store.file,
    JSON.stringify({
      op: 'assign',
      id: item.id,
      session: 'abc-123',
      by: 'board',
      at: new Date().toISOString(),
    }) + '\n',
  );
  appendFileSync(store.file, JSON.stringify({ op: 'future', id: item.id }) + '\n');
  assert.equal(store.items().length, 1);
  assert.equal(store.items()[0].state, 'open');
});

test('reopen brings a dropped item back with the same id; only a dropped item can be reopened', () => {
  const store = new BacklogStore(tmp('backlog-reopen'));
  const item = store.add({ title: 'Come back', repo: 'acme/widgets' });
  assert.throws(() => store.reopen(item.id), /only a dropped item/);
  store.start(item.id, { branch: 'feat/x', by: 'builder' });
  store.drop(item.id);
  assert.equal(store.items()[0].state, 'dropped');
  const back = store.reopen(item.id, 'eric');
  assert.equal(back.id, item.id);
  assert.equal(back.state, 'open');
  assert.equal(back.started_at, null);
  assert.equal(back.dropped_at, null);
  assert.equal(back.branch, null, 'the branch of the old start is gone');
  assert.equal(backlogCards(store.items(), [], NOW)[0].column, 'backlog');
  // a start after the drop was ignored, and one after the reopen counts
  store.start(item.id, { branch: 'feat/y' });
  assert.equal(store.items()[0].state, 'started');
});

test('an open item with a run: one card in the agent’s column while it works, then what it produced', () => {
  const store = new BacklogStore(tmp('backlog-open-agent'));
  const item = store.add({ title: 'Look into a thing', repo: 'acme/widgets' });
  const hour = 3600 * 1000;
  const ended = new Date(NOW - 10 * 60 * 1000).toISOString();
  const cardsFor = (state: BoardAgentState, endedAt: string | null, now = NOW) =>
    backlogCards(store.items(), [], now, {
      links: new Map([[item.id, linked({ agent: agentLink(state, endedAt) })]]),
      views: new Map(),
      phases: phaseFor(store.items()[0], state, endedAt, now),
    });
  // running: one card in Working, with who holds it
  const running = cardsFor('running', null);
  assert.deepEqual(
    running.map((card) => card.column),
    ['working'],
  );
  assert.equal(running[0].backlog?.agent?.links.agent?.name, 'hold-speech');
  // a question waits on you; a plan stop waits on the editor's check, so it is in Agent checks
  for (const [state, column] of [
    ['plan', 'checks'],
    ['waiting', 'waiting'],
  ] as const) {
    assert.deepEqual(
      cardsFor(state, ended).map((card) => card.column),
      [column],
      state,
    );
  }
  // research that finished is Done for an hour and then off the board, never Backlog
  assert.deepEqual(
    cardsFor('done', ended).map((card) => card.column),
    ['done'],
  );
  assert.deepEqual(
    cardsFor('done', ended, NOW + 0.5 * hour).map((card) => card.column),
    ['done'],
  );
  assert.deepEqual(cardsFor('done', ended, NOW + 2 * hour), []);
  // stopped: back in Backlog, marked tried; failed: Error
  for (const [state, column, tried] of [
    ['failed', 'error', false],
    ['stopped', 'backlog', true],
  ] as const) {
    const back = cardsFor(state, ended);
    assert.deepEqual(
      back.map((card) => card.column),
      [column],
    );
    assert.equal(back[0].backlog?.agent?.tried, tried);
  }
  // nothing names the card (an old claim row finds no run): it is Backlog, however recent the claim
  claimAt(store, item.id, 'hold-speech', new Date(NOW).toISOString());
  assert.deepEqual(
    backlogCards(store.items(), [], NOW + hour).map((card) => [card.column, card.backlog?.agent]),
    [['backlog', null]],
  );
});

test('an open item that landed with no start is Done for an hour', () => {
  const store = new BacklogStore(tmp('backlog-derived'));
  const item = store.add({ title: 'Build a thing', repo: 'shank-eric/once-upon-a-diff' });
  const landed = store.done(item.id, { sha: 'abc1234', by: 'deploy-local' });
  assert.equal(landed.state, 'open');
  const done = backlogCards(
    store.items(),
    [],
    Date.parse(landed.landed_at as string) + 1800 * 1000,
    { links: new Map() },
  );
  assert.deepEqual(
    done.map((card) => card.column),
    ['done'],
  );
  assert.deepEqual(
    backlogCards(store.items(), [], Date.parse(landed.landed_at as string) + 2 * 3600 * 1000, {
      links: new Map(),
    }),
    [],
  );
});

test('finished, unmerged branch work whose critic passed is Ready, or Ready to ship in a repo whose settings skip review; with no critic it is Waiting', () => {
  const store = new BacklogStore(tmp('backlog-ready-ship'));
  const ended = new Date(NOW - 60 * 1000).toISOString();
  for (const [repo, column, skipsReview] of [
    ['acme/widgets', 'ready', false],
    ['shank-eric/once-upon-a-diff', 'ready', false],
    ['naveenvasou/larmor', 'ready', false],
    ['naveenvasou/larmor', 'ship', true],
  ] as const) {
    const item = store.add({ title: `Work in ${repo}`, repo });
    store.start(item.id, { branch: 'feat/x', by: 'builder' });
    const cards = backlogCards(
      store.items().filter((one) => one.id === item.id),
      [],
      NOW,
      {
        links: new Map([[item.id, linked({ agent: agentLink('done', ended) })]]),
        views: new Map(),
        phases: phaseFor(
          store.items().find((one) => one.id === item.id) as BacklogItem,
          'done',
          ended,
          NOW,
          true,
          skipsReview,
        ),
      },
    );
    assert.deepEqual(
      cards.map((card) => card.column),
      [column],
      `${repo} skips_review ${skipsReview}`,
    );
  }
  // no critic has passed: Agent checks, in every repo, until one passes or the card's critic is skipped
  const bare = store.add({ title: 'No critic yet', repo: 'acme/widgets' });
  store.start(bare.id, { branch: 'feat/bare', by: 'builder' });
  const columnFor = (passedCritic: boolean) =>
    backlogCards(
      store.items().filter((one) => one.id === bare.id),
      [],
      NOW,
      {
        links: new Map([[bare.id, linked({ agent: agentLink('done', ended) })]]),
        views: new Map(),
        phases: phaseFor(
          store.items().find((one) => one.id === bare.id) as BacklogItem,
          'done',
          ended,
          NOW,
          passedCritic,
        ),
      },
    ).map((card) => card.column);
  assert.deepEqual(columnFor(false), ['checks']);
  assert.deepEqual(columnFor(true), ['ready']);
  store.skipCritic(bare.id, true);
  assert.deepEqual(columnFor(false), ['ready'], 'a recorded skip lets it through');
  store.skipCritic(bare.id, false);
  assert.deepEqual(columnFor(false), ['checks']);
});

test('skip_critic: recorded on the card by backlog skip-critic, refused on a dropped card, cleared by a reopen', () => {
  const store = new BacklogStore(tmp('backlog-skip-critic'));
  const item = store.add({ title: 'Skip it', repo: 'acme/widgets' });
  assert.equal(store.items()[0].critic_skipped, false);
  assert.equal(store.skipCritic(item.id, true).critic_skipped, true);
  assert.equal(store.skipCritic(item.id, false).critic_skipped, false);
  store.skipCritic(item.id, true);
  store.drop(item.id);
  assert.throws(() => store.skipCritic(item.id, false), /dropped/);
  assert.equal(store.reopen(item.id).critic_skipped, false);
});

test('after: a card waits for another open card until it lands or is dropped; self, unknown and cycles are refused; --off clears it', async () => {
  const home = tmp('backlog-after');
  const store = new BacklogStore(home);
  const first = store.add({ title: 'First', repo: 'acme/widgets' });
  const second = store.add({ title: 'Second', repo: 'acme/widgets' });
  assert.equal(store.after(second.id, first.id).waits_for, first.id);
  const one = () => store.items().find((item) => item.id === second.id) as BacklogItem;
  const waiting = () => waitsOn(one(), store.items())?.id ?? null;
  assert.equal(waiting(), first.id);
  assert.throws(() => store.after(first.id, first.id), /itself/);
  assert.throws(() => store.after(first.id, 'bl_nope'), /bl_nope/);
  assert.throws(() => store.after(first.id, second.id), /already waits/);
  store.done(first.id, { sha: 'abc1234' });
  assert.equal(waiting(), null, 'a landed card clears the wait');
  store.after(second.id, null);
  assert.equal(one().waits_for, null);
  const cli = await runCli(home, ['backlog', 'after', second.id, first.id]);
  assert.match(cli.stdout, /waits for/);
  assert.equal(one().waits_for, first.id);
  await runCli(home, ['backlog', 'after', second.id, '--off']);
  assert.equal(one().waits_for, null);
  store.after(second.id, first.id);
  store.drop(first.id);
  assert.equal(waiting(), null, 'a dropped card clears the wait');
});

test('holdsFor: an approved (released) base frees the card, an unreleased open one holds it; waitsOn still sees the open base; a stack frees one step at a time', () => {
  const store = new BacklogStore(tmp('backlog-holds-for'));
  const [base, mid, top] = ['Base', 'Mid', 'Top'].map((title) =>
    store.add({ title, repo: 'acme/widgets' }),
  );
  store.after(mid.id, base.id);
  store.after(top.id, mid.id);
  const items = () => store.items();
  const cardOf = (id: string) => items().find((item) => item.id === id) as BacklogItem;
  const none = new Set<string>();
  assert.equal(holdsFor(cardOf(mid.id), items(), none)?.id, base.id, 'an unapproved base holds');
  const released = releasedBases(items(), new Set([base.id]));
  assert.deepEqual([...released], [base.id]);
  assert.equal(
    holdsFor(cardOf(mid.id), items(), released),
    null,
    'an approved base frees its child',
  );
  assert.equal(
    waitsOn(cardOf(mid.id), items())?.id,
    base.id,
    'but the child still ships after it lands',
  );
  assert.equal(
    holdsFor(cardOf(top.id), items(), released)?.id,
    mid.id,
    'the grandchild is held: mid is not approved',
  );
  // mid carries a sign of release, but is itself held for the unreleased base: it releases nothing
  assert.equal(releasedBases(items(), new Set([mid.id])).size, 0);
  assert.deepEqual(
    [...releasedBases(items(), new Set([base.id, mid.id]))].sort(),
    [base.id, mid.id].sort(),
  );
  store.done(base.id, { sha: 'abc1234' });
  assert.equal(holdsFor(cardOf(mid.id), items(), none), null, 'a landed base holds nothing');
  assert.equal(releasedBases(items(), new Set([base.id])).size, 0, 'a landed card is not counted');
});

test('after refuses a cycle of any length, not only two cards', () => {
  const store = new BacklogStore(tmp('backlog-after-cycle'));
  const [one, two, three] = ['One', 'Two', 'Three'].map((title) =>
    store.add({ title, repo: 'acme/widgets' }),
  );
  store.after(one.id, two.id);
  store.after(two.id, three.id);
  assert.throws(() => store.after(three.id, one.id), /cycle/);
  store.after(three.id, null);
  store.done(three.id, { sha: 'abc1234' });
  store.after(three.id, one.id);
  assert.equal(store.items().find((item) => item.id === three.id)?.waits_for, one.id);
});

test('someday: an open card carries the flag on its board card, keeps its place, and work on it clears the flag', () => {
  const store = new BacklogStore(tmp('backlog-someday-store'));
  const first = store.add({ title: 'First', repo: 'acme/widgets' });
  const second = store.add({ title: 'Second', repo: 'acme/widgets' });
  const third = store.add({ title: 'Third', repo: 'acme/widgets' });
  const someday = (id: string) =>
    backlogCards(store.items(), [], NOW).find((card) => card.backlog?.id === id)?.backlog?.someday;
  assert.equal(someday(second.id), undefined, 'no flag, no key');

  assert.equal(store.someday(second.id, true).someday, true);
  assert.equal(someday(second.id), true);
  assert.equal(someday(first.id), undefined);
  assert.deepEqual(
    store.items().map((item) => item.id),
    [first.id, second.id, third.id],
    'the order is untouched',
  );
  assert.equal(store.someday(second.id, false).someday, false);
  assert.equal(someday(second.id), undefined, 'back in the main list');
  assert.deepEqual(
    store.items().map((item) => item.id),
    [first.id, second.id, third.id],
    'back in its old place',
  );

  // work on a someday card brings it back: an old claim row, a start, a done, a reopen
  for (const [name, act] of [
    [
      'claim',
      (id: string) => {
        claimAt(store, id, 'ou-x', new Date().toISOString());
        return store.items().find((one) => one.id === id) as BacklogItem;
      },
    ],
    ['start', (id: string) => store.start(id, { branch: 'b' })],
    ['done', (id: string) => store.done(id)],
    [
      'reopen',
      (id: string) => {
        store.drop(id);
        return store.reopen(id);
      },
    ],
  ] as const) {
    const one = store.add({ title: `via ${name}` });
    store.someday(one.id, true);
    assert.equal(act(one.id).someday, false, name);
  }

  // a drop clears it too, so list --all --someday never counts a dropped card
  const dropping = store.add({ title: 'Dropping' });
  store.someday(dropping.id, true);
  assert.equal(store.drop(dropping.id).someday, false);

  // only an open card: a started, done or dropped one is refused (and one whose run is open, below)
  const started = store.add({ title: 'Started' });
  store.start(started.id, { branch: 'c' });
  assert.throws(() => store.someday(started.id, true), /only an open card can be someday/);
  const landed = store.add({ title: 'Landed' });
  store.done(landed.id);
  assert.throws(() => store.someday(landed.id, true), /done, only an open card/);
  const gone = store.add({ title: 'Gone' });
  store.drop(gone.id);
  assert.throws(() => store.someday(gone.id, true), /dropped, only an open card/);
  assert.throws(() => store.someday('bl_nothere1', true), /no backlog item/);
});

test('someday refuses a card whose run is open, and takes one whose agent has finished', () => {
  const home = tmp('backlog-someday-claim');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const item = store.add({ title: 'Worked', repo: 'acme/widgets' });
  // an old claim row names no run: the card is free
  claimAt(store, item.id, 'ou-claimed', new Date().toISOString(), 'aaaaaaaa');
  registry.start({
    name: 'ou-claimed',
    sid: 'aaaaaaaa',
    kind: 'author',
    task: 'try it',
    card: item.id,
  });
  assert.throws(
    () => store.someday(item.id, true, null, registry.agents()),
    /is worked by ou-claimed: it can be someday once that run is over/,
  );
  registry.finish('ou-claimed', { sid: 'aaaaaaaa', state: 'failed' });
  // the run is over: the card is back in Backlog and can be set aside
  assert.equal(store.someday(item.id, true, null, registry.agents()).someday, true);
});

test('the CLI: someday takes a card out of list, list --someday shows the section, --off puts it back in its old place', async () => {
  const home = tmp('backlog-someday-cli');
  const ids: string[] = [];
  for (const title of ['One', 'Two', 'Three']) {
    const added = await runCli(home, ['backlog', 'add', title, '--repo', '']);
    ids.push(/^(bl_[a-z0-9]+) added/.exec(added.stdout)?.[1] as string);
  }
  const rows = async (...args: string[]) =>
    (await runCli(home, ['backlog', 'list', ...args])).stdout
      .trim()
      .split('\n')
      .map((line) => line.split('\t').slice(0, 2).join(' '));

  const set = await runCli(home, ['backlog', 'someday', ids[1]]);
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /someday: out of the main list/);
  // the main list: the other two, numbered, then the collapsed section's heading alone
  assert.deepEqual(await rows(), [`1 ${ids[0]}`, `2 ${ids[2]}`, 'Someday (1)']);
  // the section expanded under the same heading
  assert.deepEqual(await rows('--someday'), ['Someday (1)', `1 ${ids[1]}`]);
  assert.deepEqual(
    JSON.parse((await runCli(home, ['backlog', 'list', '--json'])).stdout).map(
      (item: { id: string }) => item.id,
    ),
    [ids[0], ids[2]],
  );
  assert.match((await runCli(home, ['backlog', 'list', '--all'])).stdout, /open \(someday\)/);

  const back = await runCli(home, ['backlog', 'someday', ids[1], '--off']);
  assert.match(back.stdout, /back in the backlog, in its old place/);
  assert.deepEqual(await rows(), [`1 ${ids[0]}`, `2 ${ids[1]}`, `3 ${ids[2]}`]);
  assert.equal(
    (await runCli(home, ['backlog', 'list', '--someday'])).stdout.trim(),
    'Nothing is someday.',
  );

  // a card an agent is running is not someday
  new AgentRegistry(home).start({
    name: 'ou-busy',
    sid: 'abcdef01',
    kind: 'author',
    task: 't',
    card: ids[0],
  });
  const refused = await runCli(home, ['backlog', 'someday', ids[0]]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /worked by ou-busy/);
  assert.notEqual((await runCli(home, ['backlog', 'someday', 'bl_nothere1'])).code, 0);
});

test('the CLI: backlog hold --reason-file and --reason - store the text, not drop it', async () => {
  const home = tmp('backlog-hold-reason-file');
  const added = await runCli(home, ['backlog', 'add', 'Paused', '--repo', '']);
  const id = /^(bl_[a-z0-9]+) added/.exec(added.stdout)?.[1] as string;
  const reasonFile = path.join(tmp('backlog-hold-reason-text'), 'reason.txt');
  writeFileSync(reasonFile, 'waiting on the vendor, a long reason\n');
  const held = await runCli(home, ['backlog', 'hold', id, '--reason-file', reasonFile]);
  assert.equal(held.code, 0, held.stderr);
  const reasonOf = () =>
    readFileSync(path.join(home, 'backlog.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('"hold"'))
      .map((line) => JSON.parse(line).reason);
  assert.deepEqual(reasonOf(), ['waiting on the vendor, a long reason']);
});

test('POST /api/board/backlog/someday moves a card in and out of the Someday section', async () => {
  const home = tmp('backlog-someday-route');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-someday-sessions'),
  });
  const id = /^(bl_[a-z0-9]+) added/.exec(
    (await runCli(home, ['backlog', 'add', 'Later', '--repo', 'acme/widgets'])).stdout,
  )?.[1] as string;
  const bridge = await startBridge({ home });
  open.push(bridge);
  const withKey = { Authorization: `Bearer ${boardKey(TOKEN)}` };
  const flag = async () =>
    (await bridge.call<BoardData>('GET', '/api/board', undefined, withKey)).body.lanes
      .flatMap((lane) => lane.cards)
      .find((one) => one.backlog?.id === id)?.backlog?.someday;
  assert.equal(await flag(), undefined);
  assert.equal(
    (await bridge.call('POST', '/api/board/backlog/someday', { id, on: true }, withKey)).status,
    200,
  );
  assert.equal(await flag(), true);
  assert.equal(
    (await bridge.call('POST', '/api/board/backlog/someday', { id, on: false }, withKey)).status,
    200,
  );
  assert.equal(await flag(), undefined);
  for (const body of [{}, { id }, { id: 'bl_nothere1', on: true }, { id: 'nope', on: true }]) {
    assert.equal(
      (await bridge.call('POST', '/api/board/backlog/someday', body, withKey)).status,
      400,
      JSON.stringify(body),
    );
  }
  assert.equal(
    (
      await bridge.call(
        'POST',
        '/api/board/backlog/someday',
        { id, on: true },
        { Authorization: `Bearer ${pageKey(TOKEN, 'x')}` },
      )
    ).status,
    403,
  );
});

test('a someday card whose agent finished: someday while its column is Backlog, plain once the run is Done', () => {
  const store = new BacklogStore(tmp('backlog-someday-finished'));
  const item = store.add({ title: 'Tried', repo: 'acme/widgets' });
  store.someday(item.id, true, null, []);
  // the run ends after the someday mark (the mark is stamped now): new work after a park leaves Backlog
  const later = Date.now() + 5 * 3600 * 1000;
  const ended = new Date(later - 10 * 60 * 1000).toISOString();
  const cardFor = (state: BoardAgentState) =>
    backlogCards(store.items(), [], later, {
      links: new Map([[item.id, linked({ agent: agentLink(state, ended) })]]),
      views: new Map(),
      phases: phaseFor(store.items()[0], state, ended, later),
    })[0];
  // failed: back in Backlog, tried, and in the Someday section
  assert.equal(cardFor('failed').column, 'backlog');
  assert.equal(cardFor('failed').backlog?.someday, true);
  // finished: the card is Done, and only a card in Backlog carries the flag
  assert.equal(cardFor('done').column, 'done');
  assert.equal(cardFor('done').backlog?.someday, undefined);
});

test('a 5,000-character note goes in through a file or stdin, with a short argv, on add and on edit', async () => {
  // an outside watchdog SIGKILLs node (137) when one argument passes about 1,000 bytes, so long text never rides in argv
  const home = tmp('backlog-long-note');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-long-note-sessions'),
  });
  const long = (mark: string) => `${mark} ${'word '.repeat(1000)}`.slice(0, 5000).trim();
  const noteOf = async (id: string) =>
    JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout).note;

  const fromFile = path.join(tmp('backlog-long-note-files'), 'note.md');
  writeFileSync(fromFile, long('file') + '\n');
  const added = await runCli(home, ['backlog', 'add', 'Long note', '--note-file', fromFile]);
  assert.equal(added.code, 0, added.stderr);
  const id = /^(bl_[a-z0-9]+) added/.exec(added.stdout)?.[1] as string;
  assert.ok(id, added.stdout);
  assert.equal(await noteOf(id), long('file'), 'one trailing newline is dropped');

  const edited = await runCli(home, ['backlog', 'edit', id, '--note-file', fromFile]);
  assert.equal(edited.code, 0, edited.stderr);
  const viaStdin = await runCli(
    home,
    ['backlog', 'edit', id, '--note', '-'],
    {},
    undefined,
    long('stdin'),
  );
  assert.equal(viaStdin.code, 0, viaStdin.stderr);
  assert.equal(await noteOf(id), long('stdin'));
  const addedStdin = await runCli(
    home,
    ['backlog', 'add', 'Long too', '--note', '-'],
    {},
    undefined,
    long('add'),
  );
  assert.equal(addedStdin.code, 0, addedStdin.stderr);
  const second = /^(bl_[a-z0-9]+) added/.exec(addedStdin.stdout)?.[1] as string;
  assert.equal(await noteOf(second), long('add'));

  // an empty file clears the note; a missing file and both forms at once are refused by name
  const emptyFile = path.join(tmp('backlog-long-note-empty'), 'empty.md');
  writeFileSync(emptyFile, '');
  assert.equal((await runCli(home, ['backlog', 'edit', id, '--note-file', emptyFile])).code, 0);
  assert.equal(await noteOf(id), null);
  const missing = await runCli(home, ['backlog', 'edit', id, '--note-file', '/nonexistent/n.md']);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /cannot read \/nonexistent\/n.md for --note/);
  const both = await runCli(home, ['backlog', 'edit', id, '--note', 'x', '--note-file', fromFile]);
  assert.match(both.stderr, /not both/);
});

test('a long card is added with --title-file or --title -, a CRLF note reads as LF, and empty stdin changes nothing', async () => {
  const home = tmp('backlog-title-file');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('backlog-title-file-sessions'),
  });
  const dir = tmp('backlog-title-file-files');
  const show = async (id: string) =>
    JSON.parse((await runCli(home, ['backlog', 'show', id])).stdout);
  const idOf = (result: { stdout: string }) =>
    /^(bl_[a-z0-9]+) added/.exec(result.stdout)?.[1] as string;

  // the title from a file, from stdin, or from words; words and a title flag together are an error
  writeFileSync(path.join(dir, 'title.txt'), 'Title from a file\n');
  const fromFile = await runCli(home, [
    'backlog',
    'add',
    '--title-file',
    path.join(dir, 'title.txt'),
  ]);
  assert.equal(fromFile.code, 0, fromFile.stderr);
  assert.equal((await show(idOf(fromFile))).title, 'Title from a file');
  const fromStdin = await runCli(
    home,
    ['backlog', 'add', '--title', '-'],
    {},
    undefined,
    'Title from stdin',
  );
  assert.equal((await show(idOf(fromStdin))).title, 'Title from stdin');
  const both = await runCli(home, [
    'backlog',
    'add',
    'Z',
    '--title-file',
    path.join(dir, 'title.txt'),
  ]);
  assert.notEqual(both.code, 0);
  assert.match(both.stderr, /words or as --title, not both/);

  // CRLF: two lines, not "one \ntwo"
  writeFileSync(path.join(dir, 'crlf.md'), 'one\r\ntwo\r\n');
  const id = idOf(
    await runCli(home, ['backlog', 'add', 'Has a note', '--note-file', path.join(dir, 'crlf.md')]),
  );
  assert.equal((await show(id)).note, 'one\ntwo');

  // empty stdin (closed, never fed) is refused and the note stays; an empty file still clears it
  const empty = await runCli(home, ['backlog', 'edit', id, '--note', '-'], {}, undefined, '');
  assert.notEqual(empty.code, 0);
  assert.match(empty.stderr, /stdin for --note was empty/);
  assert.equal((await show(id)).note, 'one\ntwo');
  writeFileSync(path.join(dir, 'empty.md'), '');
  assert.equal(
    (await runCli(home, ['backlog', 'edit', id, '--note-file', path.join(dir, 'empty.md')])).code,
    0,
  );
  assert.equal((await show(id)).note, null);
});

test('a started card merged with no merged_at is Done on the first build and off the board board_done_hours after it was first noticed', () => {
  const store = new BacklogStore(tmp('backlog-merge-noticed'));
  const item = store.add({ title: 'Merged, no time', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/no-time', by: 'builder' });
  const hour = 3600 * 1000;
  const first = Date.parse(store.items()[0].started_at as string) + 5 * hour;
  const links = new Map([[item.id, linked({ merged: true, active: false })]]);
  const columnsAt = (now: number) =>
    backlogCards(store.items(), [], now, { links, views: new Map(), phases: new Map() }).map(
      (card) => card.column,
    );
  assert.deepEqual(columnsAt(first), ['done'], 'first build: noticed now, so Done');
  // the keeper stores the first-noticed time; later builds count from it, not from their own now
  store.link(item.id, { mergeNoticedAt: new Date(first).toISOString(), by: 'keeper' });
  store.link(item.id, { mergeNoticedAt: new Date(first + 40 * hour).toISOString(), by: 'keeper' });
  assert.equal(store.items()[0].merge_noticed_at, new Date(first).toISOString(), 'kept once');
  assert.deepEqual(columnsAt(first + 0.5 * hour), ['done']);
  assert.deepEqual(columnsAt(first + 2 * hour), [], 'past board_done_hours since first noticed');
});

test('backlog drop acts on a card the keeper stored for a story', async () => {
  const home = tmp('backlog-drop-story');
  const store = new BacklogStore(home);
  const card = store.add({
    title: 'a story',
    source: 'story',
    repo: 'acme/widgets',
    branch: 'feat/x',
    story: 'story-x',
  });
  const dropped = await runCli(home, ['backlog', 'drop', card.id]);
  assert.equal(dropped.code, 0, dropped.stderr);
  assert.match(dropped.stdout, /dropped/);
  assert.equal(store.items().find((one) => one.id === card.id)?.state, 'dropped');
});

test('backlog dump prints the folded cards with their derived fields, or only the ones named', async () => {
  const home = tmp('backlog-dump');
  const store = new BacklogStore(home);
  const plain = store.add({ title: 'Plain card', by: 'dump-test' });
  const aside = store.add({ title: 'Set aside', by: 'dump-test' });
  store.someday(aside.id, true, 'dump-test');

  const all = JSON.parse((await runCli(home, ['backlog', 'dump', '--json'])).stdout);
  assert.deepEqual(all.map((one: { id: string }) => one.id).sort(), [plain.id, aside.id].sort());
  const row = all.find((one: { id: string }) => one.id === plain.id);
  assert.equal(row.standing, 'open');
  assert.equal(row.listed, true);
  assert.equal(row.closed, false);
  assert.equal(row.shipped_at, null);
  assert.equal(all.find((one: { id: string }) => one.id === aside.id).standing, 'someday');

  const one = JSON.parse((await runCli(home, ['backlog', 'dump', '--json', aside.id])).stdout);
  assert.equal(one.length, 1);
  assert.equal(one[0].id, aside.id);
  const text = (await runCli(home, ['backlog', 'dump', plain.id])).stdout;
  assert.match(text, /Plain card/);
  assert.doesNotMatch(text, /Set aside/);
  assert.notEqual((await runCli(home, ['backlog', 'dump', 'bl_nope'])).code, 0);
});
