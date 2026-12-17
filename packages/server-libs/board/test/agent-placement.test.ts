import { test } from 'node:test';
import { setRepoAliases } from '@once-upon-a-diff/terms/ids';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import path from 'node:path';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { finishedColumn, landedFor } from '../src/agent-home.ts';
import { NO_PARENT, runViews } from '../src/stages/agents.ts';
import { placeAgents } from '../src/stages/place-agents.ts';
import { columnOf } from '../src/columns.ts';
import { worktreeSection } from '../src/stages/worktrees.ts';
import { markFinished, readFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { WorktreeFacts, WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import { backlogCards } from '@once-upon-a-diff/state/queues/backlog/index';
import { agentLinks } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { nestCardAgents } from '../src/stages/backlog.ts';
import type { BuildContext } from '../src/stages/types.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardAgent, BoardCard } from '@once-upon-a-diff/contracts/types';

const NOW = Date.parse('2026-11-03T15:30:00Z');
const ctx = () =>
  ({
    home: tmp('placement-home'),
    now: new Date(NOW),
    nowMs: NOW,
    settings: { finishedWaitMinutes: 30, doneHours: 4 },
    facts: { looks: { movedPast: () => null } },
  }) as unknown as BuildContext;

/** A work card (or a session card, with `kind`), as far as placement reads it. */
const card = (over: Partial<BoardCard>): BoardCard =>
  ({
    id: `c:${over.repo}:${over.branch}`,
    kind: 'work',
    title: 'card',
    repo: 'acme/widgets',
    branch: null,
    lane: over.repo ?? 'x',
    pr: null,
    sessions: [],
    agents: [],
    ...over,
  }) as unknown as BoardCard;

/** An agent with no registered placement fields, or a registered author with fields. */
const agent = (over: Partial<LedgerAgent> = {}): LedgerAgent => ({
  sid: 'aaaaaaaa',
  name: 'helper',
  state: 'running',
  model: null,
  modelName: null,
  task: null,
  started: new Date(NOW - 600000),
  ended: null,
  outcome: null,
  ...over,
});
const registered = (over: Partial<LedgerAgent> = {}): LedgerAgent =>
  agent({ kind: 'author', ...over });

/**
 * The stored `agent` cards a run's `ic_` card id has once the keeper or `card backfill` has written them (what the board joins by),
 * attached to the repo and branch of the first author, fixer or storyteller run that has them (what `agent start` records).
 */
const storedOf = (agents: LedgerAgent[]): BacklogItem[] =>
  [...new Set(agents.map((one) => one.card).filter((id) => id?.startsWith('ic_')))].map((id) => {
    const writer = agents.find(
      (one) =>
        one.card === id &&
        ['author', 'fixer', 'storyteller'].includes(one.kind ?? '') &&
        one.repo &&
        one.branch,
    );
    const attached = writer
      ? { repo: writer.repo ?? null, branch: writer.branch ?? '', at: '' }
      : null;
    return { id, source: 'agent', state: 'open', attached } as BacklogItem;
  });
const place = (
  agents: LedgerAgent[],
  cards: BoardCard[],
  items: BacklogItem[] = [],
  stored: BacklogItem[] = [...items, ...storedOf(agents)],
) => placeAgents(ctx(), cards, { agents, pin: null, items, stored });
const nestedIn = (target: BoardCard) => target.agents.map((one) => one.name);

const makeX = () => card({ branch: 'feat/x', pr: { number: 7 } as BoardCard['pr'] });
const makeY = () => card({ branch: 'feat/y', pr: { number: 8 } as BoardCard['pr'] });

test('an agent with no registered repo, branch or PR whose task names a card’s branch and PR is not nested there: gated or tied to its parent, it is a card of its own', () => {
  const featX = makeX();
  const featY = makeY();
  // the launching session is on feat/x, and the task says feat/x and PR #7: text used to tie it
  const parent = card({
    kind: 'session',
    repo: 'acme/widgets',
    branch: 'feat/x',
    sessions: [{ id: 'aaaaaaaa-1111' } as BoardCard['sessions'][number]],
  });
  for (const state of ['running', 'plan', 'fixing'] as const) {
    const cards = [featX, featY, parent];
    const added = place(
      [agent({ name: `ou-${state}`, state, task: 'check feat/x, PR #7' })],
      cards,
    );
    assert.deepEqual(nestedIn(featX), [], state);
    assert.equal(added.length, 1, `${state} is a card of its own`);
    assert.equal(added[0].lane, 'acme/widgets', `${state} sits on its parent session's lane`);
  }
  const review = place(
    [agent({ name: 'ou-rev', state: 'waiting', review: true, task: 'story for PR #7' })],
    [featX],
  );
  assert.deepEqual(nestedIn(featX), []);
  assert.equal(review.length, 1);
  assert.equal(review[0].column, 'ready');
  const reviewer = place(
    [agent({ name: 'review-x', kind: 'critic', task: 'review of feat/x' })],
    [featX],
  );
  assert.deepEqual(nestedIn(featX), []);
  assert.equal(reviewer.length, 1);
});

test('a registered agent with no card is not nested by its repo, branch, PR or what its task says: it is a card of its own', () => {
  const featX = makeX();
  const featY = makeY();
  const cards = [featX, featY];
  const item = { id: 'bl_aaaaaa111111', repo: 'acme/widgets', branch: 'feat/y' };
  const runs = [
    // gated (plan), task naming feat/x, registered on feat/y
    registered({
      name: 'ou-plan',
      state: 'plan',
      task: 'plan check for feat/x, PR #7',
      repo: 'acme/widgets',
      branch: 'feat/y',
    }),
    // a reviewer on PR 7
    registered({ name: 'rv-seven', kind: 'critic', repo: 'acme/widgets', pr: 7 }),
    // a finished research run on a registered branch
    registered({
      name: 'rs',
      kind: 'research',
      state: 'done',
      repo: 'acme/widgets',
      branch: 'feat/x',
      ended: new Date(NOW - 60000),
    }),
    // a finished builder whose finish names a branch and a PR
    registered({
      name: 'ou-done',
      state: 'done',
      repo: 'acme/widgets',
      result: { branch: 'feat/y', pr: 7 },
      ended: new Date(NOW - 60000),
    }),
  ];
  const added = place(runs, cards, [item as BacklogItem]);
  assert.deepEqual(nestedIn(featX), []);
  assert.deepEqual(nestedIn(featY), []);
  assert.deepEqual(added.map((one) => one.title).sort(), ['ou-done', 'ou-plan', 'rs', 'rv-seven']);
});

test('an implicit card whose repo and branch have a work card rides on it; with no work card it is a card of its own', () => {
  const featX = makeX();
  const sessionOnly = card({ kind: 'session', repo: 'acme/widgets', branch: 'feat/z' });
  const author = registered({
    name: 'ou-implicit',
    card: 'ic_aaaaaaaaaaaa',
    repo: 'acme/widgets',
    branch: 'feat/x',
  });
  // a critic of the same implicit card: its own start carries the card's branch
  const critic = registered({
    name: 'rv-implicit',
    kind: 'critic',
    card: 'ic_aaaaaaaaaaaa',
    repo: 'acme/widgets',
    branch: 'feat/x',
  });
  assert.deepEqual(place([author, critic], [featX]), []);
  assert.deepEqual(nestedIn(featX), ['ou-implicit', 'rv-implicit']);
  // the branch's session card counts as a home too, a PR number alone does not
  const onSession = place([{ ...author, branch: 'feat/z', name: 'ou-z' }], [sessionOnly]);
  assert.deepEqual(onSession, []);
  assert.deepEqual(nestedIn(sessionOnly), ['ou-z']);
  // a card with no recorded attach (a critic or helper only, which writes none) is on no work card: no branch name is matched
  const unattached = storedOf([author]).map((one) => ({ ...one, attached: null }));
  const critics = place([critic], [makeX()], [], unattached);
  assert.equal(critics.length, 1);
  assert.equal(critics[0].title, 'rv-implicit');
  const lone = place([{ ...author, name: 'ou-lone', branch: 'feat/none' }], [makeX()]);
  assert.equal(lone.length, 1);
  assert.equal(lone[0].title, 'ou-lone');
  // another repo's branch of the same name is not its home, and neither is a run with no repo
  assert.equal(place([{ ...author, repo: 'acme/other' }], [makeX()]).length, 1);
  assert.equal(place([{ ...author, repo: null }], [makeX()]).length, 1);
});

test('a storyteller silent for a day on an implicit card whose author finished does not hold the card in Working, placed before or after the author', () => {
  const ago = (hours: number) => new Date(NOW - hours * 3600 * 1000);
  const author = registered({
    name: 'ou-author',
    card: 'ic_bbbbbbbbbbbb',
    state: 'done',
    started: ago(30),
    ended: ago(0.2),
    lastEvent: ago(0.2),
    result: { commit: 'abc1234' },
  });
  const storyteller = (name: string) =>
    agent({
      name,
      kind: 'storyteller',
      card: 'ic_bbbbbbbbbbbb',
      state: 'running',
      started: ago(30),
      lastEvent: ago(28),
    });
  const helper = agent({
    name: 'ou-help',
    kind: 'helper',
    card: 'ic_bbbbbbbbbbbb',
    state: 'running',
    started: ago(30),
    lastEvent: ago(28),
  });
  for (const runs of [
    [author, storyteller('story-x')],
    [author, helper],
  ]) {
    const added = place(runs, []);
    const label = runs.map((one) => one.name).join(' ');
    assert.equal(added.length, 1, label);
    assert.notEqual(added[0].column, 'working', label);
    assert.equal(added[0].agents.length, 2, label);
  }
  // placed before the author, the silent run is the card's own head, but it never decides the column: the author's does
  const first = place([storyteller('story-x'), author], []);
  assert.equal(first.length, 1);
  assert.equal(first[0].agents.length, 2);
  assert.equal(first[0].column, place([author], [])[0].column);
  assert.equal(first[0].column, 'done');
  // and a live run placed after the silent head takes the column from it
  const liveAfter = place(
    [storyteller('story-x'), { ...helper, name: 'ou-live', lastEvent: ago(0.1), started: ago(1) }],
    [],
  );
  assert.equal(liveAfter[0].column, 'working');
  // a live helper still takes the column from a finished head
  const live = place(
    [author, { ...helper, name: 'ou-live', lastEvent: ago(0.1), started: ago(1) }],
    [],
  );
  assert.equal(live[0].column, 'working');
});

test('an agent’s lane is its registered repo’s lane, else its launching session’s: never its task', () => {
  const parentCard = card({
    kind: 'session',
    repo: 'acme/parent',
    branch: null,
    lane: 'acme/parent',
    sessions: [{ id: 'aaaaaaaa-1111' } as BoardCard['sessions'][number]],
  });
  const other = card({ repo: 'acme/widgets', branch: 'feat/x', lane: 'acme/widgets' });
  const cards = [parentCard, other];
  const lane = (over: Partial<LedgerAgent>, sid = 'aaaaaaaa') =>
    place(
      [agent({ sid, name: 'a', task: 'widgets-worktrees/x for widgets and larmor', ...over })],
      cards,
    )[0].lane;
  assert.equal(lane({ repo: 'acme/larmor', cwd: '/x/larmor-worktrees/y' }), 'acme/larmor');
  // Eric, 11/6: shank-eric/larmor is a typo of naveenvasou/larmor, so a run typed with it sits on the naveenvasou lane
  setRepoAliases({ 'shank-eric/larmor': 'naveenvasou/larmor' });
  assert.equal(
    lane({ repo: 'shank-eric/larmor', cwd: '/x/larmor' }),
    'naveenvasou/larmor',
    'a named typo reads as its repo',
  );
  assert.equal(lane({}), 'acme/parent', 'the task names widgets and a worktree, and is ignored');
  assert.equal(lane({ cwd: '/x/y' }), 'acme/parent', 'a cwd alone is not a lane');
  assert.equal(lane({}, 'deadbeef'), NO_PARENT);
  assert.equal(lane({ kind: 'author' }, 'deadbeef'), NO_PARENT);
});

const started = (id: string, branch: string): BacklogItem =>
  ({
    id,
    title: 't',
    repo: 'acme/widgets',
    branch,
    state: 'started',
    landed_at: null,
    attached: { repo: 'acme/widgets', branch, at: '2026-10-26T09:00:00Z' },
  }) as unknown as BacklogItem;
const view = (sid: string, name: string): BoardAgent =>
  ({ key: `${sid}:${name}`, name, state: 'running' }) as unknown as BoardAgent;

test('two agents of one name in different sessions are two agents on a card, and one agent is still listed once', () => {
  const item = started('bl_bbbbbb222222', 'feat/x');
  const target = card({ branch: 'feat/x', agents: [view('bbbbbbbb', 'ou-x')] });
  // the agent of the same name, from another session
  nestCardAgents([item], [target], new Map([[item.id, [view('aaaaaaaa', 'ou-x')]]]));
  assert.deepEqual(
    target.agents.map((one) => one.key),
    ['bbbbbbbb:ou-x', 'aaaaaaaa:ou-x'],
  );
  nestCardAgents([item], [target], new Map([[item.id, [view('aaaaaaaa', 'ou-x')]]]));
  assert.equal(target.agents.length, 2, 'the same agent is not listed twice');

  // the Backlog column's own nesting (backlogCards) says the same
  const other = card({ branch: 'feat/x', agents: [view('bbbbbbbb', 'ou-x')] });
  backlogCards([item], [other], NOW, {
    links: new Map(),
    views: new Map([[item.id, [view('aaaaaaaa', 'ou-x')]]]),
  });
  assert.equal(other.agents.length, 2);
  // a view with no key is nobody's twin
  const keyless = card({ branch: 'feat/x', agents: [{ name: 'ou-x' } as BoardAgent] });
  nestCardAgents([item], [keyless], new Map([[item.id, [{ name: 'ou-x' } as BoardAgent]]]));
  assert.equal(keyless.agents.length, 2);
});

test('a finished agent stays inside its card for an hour by default, never less than the finished wait', () => {
  const home = tmp('placement-done-hour');
  const finished = (minutesAgo: number) =>
    registered({
      name: 'ou-done',
      state: 'done',
      outcome: 'committed abc1234',
      card: 'ic_cccccccccccc',
      repo: 'acme/widgets',
      branch: 'feat/x',
      ended: new Date(NOW - minutesAgo * 60000),
    });
  const nestedAfter = (settings: BuildContext['settings'], minutesAgo: number) => {
    const featX = makeX();
    placeAgents({ ...ctx(), home, settings } as unknown as BuildContext, [featX], {
      agents: [finished(minutesAgo)],
      pin: null,
      stored: storedOf([finished(minutesAgo)]),
    });
    return nestedIn(featX);
  };
  const defaults = readSettings(home).board;
  assert.equal(defaults.doneHours, 1);
  assert.deepEqual(nestedAfter(defaults, 30), ['ou-done'], 'finished 30 minutes ago: shown');
  assert.deepEqual(nestedAfter(defaults, 120), [], 'finished 2 hours ago: gone');
  // the finished wait is a floor: a long wait keeps it past the hour
  assert.deepEqual(nestedAfter({ ...defaults, finishedWaitMinutes: 180 }, 120), ['ou-done']);
  // the setting still overrides the default
  writeJson(path.join(home, 'config.json'), { board_done_hours: 4 });
  assert.deepEqual(nestedAfter(readSettings(home).board, 120), ['ou-done']);
});

test('Finish clears a finished agent nested in a card, and a new line brings it back', () => {
  const home = tmp('placement-finish-nested');
  const finished = registered({
    name: 'ou-done',
    state: 'done',
    card: 'ic_cccccccccccc',
    repo: 'acme/widgets',
    branch: 'feat/x',
    ended: new Date(NOW - 5 * 60000),
  });
  const run = (agents: LedgerAgent[]) => {
    const featX = makeX();
    placeAgents({ ...ctx(), home } as unknown as BuildContext, [featX], {
      agents,
      pin: null,
      stored: storedOf(agents),
    });
    return nestedIn(featX);
  };
  assert.deepEqual(run([finished]), ['ou-done']);
  markFinished(home, 'aaaaaaaa:ou-done', NOW - 60000);
  assert.deepEqual(run([finished]), [], 'cleared by Finish');
  assert.deepEqual(
    run([{ ...finished, ended: new Date(NOW - 30000) }]),
    ['ou-done'],
    'it did something more after the click',
  );
});

test('a failed agent nested in a card puts the card in Error, not Waiting or Idle, and stays a line on it', () => {
  const sessionCard = card({
    kind: 'session',
    repo: 'acme/widgets',
    branch: 'feat/z',
    sessions: [{ id: 'cccccccc-1', status: 'idle' } as BoardCard['sessions'][number]],
  });
  placeAgents(ctx(), [sessionCard], {
    agents: [
      registered({
        name: 'ou-broke',
        state: 'failed',
        card: 'ic_cccccccccccc',
        repo: 'acme/widgets',
        branch: 'feat/z',
        ended: new Date(NOW - 60000),
      }),
    ],
    pin: null,
    stored: [
      {
        id: 'ic_cccccccccccc',
        source: 'agent',
        state: 'open',
        attached: { repo: 'acme/widgets', branch: 'feat/z', at: '' },
      } as BacklogItem,
    ],
  });
  assert.deepEqual(nestedIn(sessionCard), ['ou-broke']);
  const columnWith = (pr: BoardCard['pr'], agents: BoardCard['agents']) =>
    columnOf({ sessions: sessionCard.sessions, agents, pr, story: null, building: false });
  assert.equal(columnWith(null, sessionCard.agents), 'error');
  assert.equal(
    columnWith({ state: 'merged' } as BoardCard['pr'], sessionCard.agents),
    'done',
    'a merged card stays Done',
  );
});

/** A worktree the scanner has, on feat/x, which something is working in. */
const facts = (dir: string) =>
  ({
    path: dir,
    main: dir,
    mainBranch: 'main',
    repo: 'acme/widgets',
    branch: 'feat/x',
    head: 'abc',
    detached: false,
    locked: false,
    lastCommitMs: NOW,
    created: NOW,
    unmoved: false,
    modified: 0,
    untracked: 0,
    statusHead: 'abc',
    statusAt: NOW,
    unpushed: 0,
    sizeKb: 1,
    sizeAt: NOW,
    defaultBranch: 'main',
    merged: false,
    superseded: false,
    onRemote: false,
    reachable: true,
    ignored: [],
  }) as WorktreeFacts;

test('a worktree goes on the card of the agent holding it by key, not by name; agent task text finds none', () => {
  const dir = tmp('placement-worktree');
  const kicked: string[] = [];
  const scanner = {
    kick: (seeds: string[]) => kicked.push(...seeds),
    read: () => ({ items: [facts(dir)], scanning: false, finished: NOW, prunable: [] }),
  } as unknown as WorktreeScanner;
  const review = { kickBranch: () => {}, branchPr: () => undefined } as unknown as PrWatcher;
  // two agents of one name, started at the same time, in two sessions; only the second works in the worktree
  const same = { name: 'ou-x', started: new Date(NOW - 600000), state: 'running' as const };
  const other = registered({ ...same, sid: 'aaaaaaaa', task: `look at ${dir}` });
  const holder = registered({ ...same, sid: 'bbbbbbbb', cwd: dir });
  const onCard = (agent: LedgerAgent): BoardCard =>
    card({
      repo: 'acme/other',
      branch: `b-${agent.sid}`,
      agents: [{ ...view(agent.sid, agent.name), started_at: agent.started?.toISOString() }],
    } as Partial<BoardCard>);
  const cards = [onCard(other), onCard(holder)];
  worktreeSection({
    scanner,
    seenCheckouts: [],
    review,
    cards,
    live: [],
    sessionViews: new Map(),
    agents: [other, holder],
    keepBranches: [],
    nowMs: NOW,
  });
  assert.equal(cards[0].worktrees, undefined, 'the same-named agent of another session');
  assert.equal(cards[1].worktrees?.length, 1);
  assert.deepEqual(
    kicked.filter((seed) => seed === dir),
    [dir],
    'the holder’s registered cwd is a place to look, once',
  );
});

test('a done author with no result whose registered card has landed is Done, with what it did and why on its card', () => {
  const ended = new Date(NOW - 5 * 60000);
  const author = registered({
    name: 'ou-rename',
    state: 'done',
    task: 'card bl_aaaaaa111111 rename builders; plan stop',
    card: 'bl_aaaaaa111111',
    result: null,
    started: new Date(NOW - 3600000),
    ended,
    lastEvent: ended,
    outcome: 'landed at fc59563 (closed 11/4 by sid 989b3246)',
  });
  assert.equal(finishedColumn(author, true), 'done');
  assert.equal(finishedColumn(author, false), 'done', 'not landed: an author that made nothing');
  assert.equal(finishedColumn({ ...author, state: 'stopped' }, true), 'done', 'a stopped run');
  const item = {
    id: 'bl_aaaaaa111111',
    title: 'Rename builders to authors',
    repo: 'acme/widgets',
    branch: 'rename',
    state: 'done',
    landed_at: '2026-11-03T15:20:00Z',
    landed_sha: 'fc5956306d994c30c0a7d34578e216c73294d275',
  } as unknown as BacklogItem;
  const [own] = place([author], [], [item]);
  assert.equal(own.column, 'done');
  assert.deepEqual(own.agents[0].summary, {
    did: 'Rename builders to authors',
    why: 'landed fc59563',
  });
});

test('a finished agent’s summary says why it is done from its fields, never its outcome text', () => {
  const ended = new Date(NOW - 5 * 60000);
  const why = (over: Partial<LedgerAgent>) =>
    place(
      [
        registered({
          name: 'x',
          state: 'done',
          started: new Date(NOW - 3600000),
          ended,
          lastEvent: ended,
          outcome: 'free text',
          ...over,
        }),
      ],
      [],
    )[0].agents[0].summary?.why;
  assert.equal(why({ state: 'failed' }), 'failed');
  assert.equal(why({ state: 'stopped' }), 'stopped');
  assert.equal(why({ kind: 'critic', findings: 0 }), 'critic clean');
  assert.equal(why({ kind: 'critic', findings: 3 }), '3 findings');
  assert.equal(why({ kind: 'critic' }), 'critic done');
  assert.equal(why({ result: { commit: 'abcdef1234', branch: 'b' } }), 'committed abcdef1');
  assert.equal(why({ result: { pr: 12 } }), 'PR #12');
  assert.equal(why({ result: { branch: 'feat/z' } }), 'on feat/z');
  assert.equal(why({ kind: 'research' }), 'research done');
  assert.equal(why({ kind: 'author' }), 'made nothing to point at');
  assert.equal(why({ kind: 'helper' }), 'done');
});

test('a finished agent’s did line is its card’s title, else its task, and is left out when it would repeat the card’s title', () => {
  const ended = new Date(NOW - 5 * 60000);
  const did = (over: Partial<LedgerAgent>) =>
    place(
      [
        registered({
          name: 'deploy-x',
          kind: 'helper',
          state: 'done',
          started: new Date(NOW - 3600000),
          ended,
          lastEvent: ended,
          ...over,
        }),
      ],
      [],
    )[0].agents[0].summary?.did;
  assert.equal(did({ task: 'ff deploy x' }), 'ff deploy x');
  assert.equal(did({ task: 'deploy-x' }), null, 'the task is its name, the card’s title');
  assert.equal(did({ task: null }), null);
  // a running agent's card has no summary
  assert.equal(place([registered({ name: 'r', state: 'running' })], [])[0].agents[0].summary, null);
});

const landedStart = new Date(NOW - 3600000);
const landedItem = (over: Partial<BacklogItem> = {}) =>
  ({
    id: 'bl_aaaaaa222222',
    title: 'Landed card',
    repo: 'acme/widgets',
    branch: 'b',
    state: 'done',
    landed_at: new Date(NOW - 30 * 60000).toISOString(),
    landed_sha: 'abcdef1234567',
    ...over,
  }) as unknown as BacklogItem;
const onLandedCard = (over: Partial<LedgerAgent>, item: BacklogItem) => {
  const ended = new Date(NOW - 5 * 60000);
  const [own] = place(
    [
      registered({
        name: 'ou-x',
        state: 'done',
        card: 'bl_aaaaaa222222',
        result: null,
        started: landedStart,
        ended,
        lastEvent: ended,
        ...over,
      }),
    ],
    [],
    [item],
  );
  return { column: own.column, why: own.agents[0].summary?.why };
};

test('a card marked done with no sha is landed: Done, and it says landed, not that it made nothing', () => {
  assert.deepEqual(onLandedCard({}, landedItem({ landed_sha: null })), {
    column: 'done',
    why: 'landed',
  });
});

test('a research run keeps Research though its card landed', () => {
  assert.deepEqual(onLandedCard({ kind: 'research' }, landedItem()), {
    column: 'research',
    why: 'research done',
  });
});

test('a card dropped after it landed is not landed for its agent, and its finished run is off the board', () => {
  assert.equal(landedFor({ started: landedStart }, landedItem({ state: 'dropped' })), false);
  const ended = new Date(NOW - 5 * 60000);
  const run = registered({
    name: 'ou-x',
    state: 'stopped',
    card: 'bl_aaaaaa222222',
    started: landedStart,
    ended,
    lastEvent: ended,
  });
  assert.deepEqual(place([run], [], [landedItem({ state: 'dropped' })]), []);
});

test('a landing from before the run started is an earlier run’s; one at its start counts', () => {
  const before = new Date(landedStart.getTime() - 60000).toISOString();
  assert.deepEqual(onLandedCard({}, landedItem({ landed_at: before })), {
    column: 'done',
    why: 'made nothing to point at',
  });
  assert.deepEqual(onLandedCard({}, landedItem({ landed_at: landedStart.toISOString() })), {
    column: 'done',
    why: 'landed abcdef1',
  });
});

/** What pendingReview says of an unpushed commit on feat/x. */
const PENDING = {
  pushed: false,
  pr: 'none' as const,
  branch: 'feat/x',
  path: '/wt/feat-x',
  working: false,
  tip: 'c80964d00000000000000000000000000000000',
};

/** The tip of feat/x's worktree: the commit the author below finished with. */
const TIP = 'c80964d9' + '0'.repeat(32);

/** A finished author's commit on feat/x, the scanner's facts of its worktree, and what GitHub said of its PR. */
const committer = (over: Partial<LedgerAgent> = {}) => {
  const ended = new Date(NOW - 5 * 60000);
  return registered({
    name: 'ou-commit',
    state: 'done',
    task: 'bump the lockfile',
    repo: 'acme/widgets',
    branch: 'feat/x',
    result: { commit: 'c80964d9', branch: 'feat/x' },
    started: new Date(NOW - 3600000),
    ended,
    lastEvent: ended,
    ...over,
  });
};
/** A finished author's commit on feat/x, registered under the card `card`. */
const onCard = (card: string, over: Partial<LedgerAgent> = {}) => committer({ card, ...over });
const placeWith = (
  agents: LedgerAgent[],
  options: {
    cards?: BoardCard[];
    tree?: Partial<WorktreeFacts> | null;
    /** GitHub's answer: null is no PR (the default), undefined not answered yet */
    pr?: unknown;
    items?: BacklogItem[];
    home?: string;
    /** GitHub's answer for a typed PR number (null: not answered yet), and the numbers asked for */
    info?: unknown;
    asked?: number[];
    /** what the board's movedPast lookup answers (null: not known yet, the default); the tip pairs asked are pushed to `looks` */
    moved?: boolean | null;
    looks?: string[][];
  } = {},
) => {
  const { cards = [], tree = {}, items = [], home, info = null, asked = [] } = options;
  const pr = 'pr' in options ? options.pr : null;
  const review = {
    branchPr: () => pr,
    kickInfo: (_repo: string, number: number) => asked.push(number),
    info: () => info,
  } as unknown as PrWatcher;
  const lookups = {
    tipOf: () => (tree && 'head' in tree ? (tree.head ?? null) : TIP),
    movedPast: (_checkout: string, told: string, tip: string) => {
      options.looks?.push([told, tip]);
      return options.moved ?? null;
    },
  };
  return placeAgents(
    {
      ...ctx(),
      ...(home ? { home } : {}),
      facts: { review, looks: lookups },
    } as unknown as BuildContext,
    cards,
    {
      agents,
      pin: null,
      items,
      stored: [...items, ...storedOf(agents)],
      trees: tree ? [{ ...facts('/wt/feat-x'), head: TIP, unpushed: 1, ...tree }] : [],
    },
  );
};
const ownCard = (agent: LedgerAgent, options: Parameters<typeof placeWith>[1] = {}) => {
  const [own] = placeWith([agent], options);
  return own && { column: own.column, why: own.agents[0].summary?.why };
};

test('a storyteller with no card joins the work card of the PR it recorded, never a branch: with no PR it is a card of its own', () => {
  const storyteller = (over: Partial<LedgerAgent> = {}) =>
    registered({
      name: 'story-pr-7',
      kind: 'storyteller',
      repo: 'acme/widgets',
      pr: 7,
      ...over,
    });
  const prCard = card({ branch: 'feat/renamed', pr: { number: 7 } as BoardCard['pr'] });
  assert.deepEqual(placeWith([storyteller()], { cards: [prCard] }), []);
  assert.deepEqual(nestedIn(prCard), ['story-pr-7']);
  const onBranch = makeX();
  const branchOnly = placeWith([storyteller({ pr: undefined, branch: 'feat/x' })], {
    cards: [onBranch],
  });
  assert.deepEqual(nestedIn(onBranch), []);
  assert.equal(branchOnly.length, 1);
  assert.equal(branchOnly[0].title, 'story-pr-7');
  assert.equal(placeWith([storyteller({ pr: 8 })], { cards: [makeX()] }).length, 1);
  assert.equal(placeWith([storyteller({ repo: 'acme/other' })], { cards: [makeX()] }).length, 1);
  assert.equal(
    placeWith([storyteller({ card: 'bl_aaaaaa111111' })], { cards: [makeX()] }).length,
    1,
  );
});

test('an author’s commit on a branch with no PR, not merged, is Ready for your review, not Done', () => {
  assert.deepEqual(ownCard(committer()), {
    column: 'ready',
    why: 'committed c80964d, not pushed',
  });
  assert.deepEqual(
    ownCard(committer(), { tree: { unpushed: 0, onRemote: true } }),
    { column: 'ship', why: 'committed c80964d, no PR' },
    'pushed with no PR is Ready to ship, with no approval',
  );
  assert.deepEqual(
    ownCard(committer(), { tree: { unpushed: null } }),
    { column: 'ready', why: 'committed c80964d, not pushed' },
    'push state not known: Ready for your review',
  );
  assert.deepEqual(
    ownCard(committer({ card: 'bl_aaaaaa333333' })),
    { column: 'ready', why: 'committed c80964d, not pushed' },
    'with a card that has not landed',
  );
  assert.deepEqual(
    ownCard(committer({ branch: null, result: { commit: 'c80964d9', branch: 'feat/x' } })),
    { column: 'ready', why: 'committed c80964d, not pushed' },
    'the finish event’s branch',
  );
});

test('an author’s merged commit is Done, as before', () => {
  const done = { column: 'done', why: 'committed c80964d' };
  assert.deepEqual(ownCard(committer(), { tree: { merged: true } }), done, 'merged locally');
  assert.deepEqual(
    ownCard(committer(), { tree: { superseded: true } }),
    done,
    'its patch is in main',
  );
  assert.deepEqual(
    ownCard(committer(), {
      pr: {
        number: 9,
        state: 'merged',
        merged_at: '2026-11-03T15:00:00Z',
        head_oid: 'f'.repeat(40),
      },
    }),
    done,
    'squash-merged: GitHub has the merged PR',
  );
  assert.deepEqual(ownCard(committer(), { tree: { merged: null } }), done, 'merge state unknown');
  assert.deepEqual(ownCard(committer(), { pr: undefined }), done, 'GitHub has not answered');
  assert.deepEqual(ownCard(committer(), { tree: null }), done, 'no worktree the scanner lists');
  assert.deepEqual(
    ownCard(committer(), { tree: { branch: 'feat/other' } }),
    done,
    'another branch',
  );
  assert.deepEqual(ownCard(committer(), { tree: { repo: 'acme/other' } }), done, 'another repo');
  assert.deepEqual(
    ownCard(committer({ branch: 'main', result: { commit: 'c80964d9', branch: 'main' } }), {
      tree: { branch: 'main' },
    }),
    done,
    'a commit on a default branch is in it',
  );
});

test('an agent-made card whose author finished with a commit goes Done once its branch’s PR merged, and rides on its branch’s work card instead of showing twice', () => {
  const stored = [
    {
      id: 'ic_builtcard001',
      source: 'agent',
      state: 'open',
      attached: { repo: 'acme/widgets', branch: 'feat/x', at: '' },
    },
  ] as BacklogItem[];
  const author = committer({ card: 'ic_builtcard001' });
  const merged = {
    number: 9,
    state: 'merged',
    merged_at: '2026-11-03T15:00:00Z',
    head_oid: 'f'.repeat(40),
  };
  // built, branch not merged: its own card, Ready for your review
  const [open] = placeWith([author], { items: stored });
  assert.equal(open.column, 'ready');
  // the PR merged: Done
  const [gone] = placeWith([author], { items: stored, pr: merged });
  assert.equal(gone.column, 'done');
  // the branch has a work card: the agent card rides on it, no second card
  const work = card({ branch: 'feat/x', pr: { number: 9 } as BoardCard['pr'] });
  assert.deepEqual(placeWith([author], { items: stored, cards: [work] }), []);
  assert.deepEqual(nestedIn(work), ['ou-commit']);
});

test('an author’s commit whose branch has a PR follows the PR’s rules', () => {
  const open = { number: 9, state: 'open', merged_at: null };
  assert.deepEqual(ownCard(committer(), { pr: open }), {
    column: 'pr_open',
    why: 'committed c80964d, PR open',
  });
  assert.deepEqual(
    ownCard(committer(), { pr: open, tree: { unpushed: 0 } }),
    { column: 'pr_open', why: 'committed c80964d, PR open' },
    'pushed or not',
  );
  // with the PR's card on the board, the author's implicit card rides on it, and the card's column is the PR's
  const prCard = card({ branch: 'feat/x', pr: { number: 9, state: 'open' } as BoardCard['pr'] });
  assert.deepEqual(
    placeWith([committer({ card: 'ic_dddddddddddd' })], { cards: [prCard], pr: open }),
    [],
  );
  assert.deepEqual(nestedIn(prCard), ['ou-commit']);
  assert.equal(
    columnOf({
      sessions: [],
      agents: prCard.agents,
      pr: prCard.pr,
      story: null,
      building: false,
    }),
    'pr_open',
  );
});

test('a critic, a helper, a research run, a stopped author and a landed card keep their columns beside an unpushed commit', () => {
  assert.deepEqual(ownCard(committer({ kind: 'critic', findings: 0 })), {
    column: 'done',
    why: 'critic clean',
  });
  assert.deepEqual(ownCard(committer({ kind: 'helper' })), {
    column: 'done',
    why: 'committed c80964d',
  });
  assert.deepEqual(ownCard(committer({ kind: 'research' })), {
    column: 'done',
    why: 'committed c80964d',
  });
  assert.deepEqual(ownCard(committer({ state: 'stopped' })), { column: 'done', why: 'stopped' });
  assert.deepEqual(ownCard(committer({ state: 'failed' })), { column: 'error', why: 'failed' });
  assert.deepEqual(
    ownCard(committer({ card: 'bl_aaaaaa222222', started: landedStart }), {
      items: [landedItem()],
    }),
    { column: 'done', why: 'landed abcdef1' },
  );
  assert.equal(finishedColumn(committer(), true, PENDING), 'done', 'a landing comes first');
});

test('a running research run is in Thinking, and a finished one in Research', () => {
  const column = (over: Partial<LedgerAgent>) =>
    ownCard(committer({ kind: 'research', result: undefined, ...over }), { tree: null })?.column;
  assert.equal(column({ state: 'running', ended: undefined }), 'thinking');
  assert.equal(column({ state: 'done' }), 'research');
  assert.equal(column({ state: 'running', ended: undefined, kind: 'helper' }), 'working');
});

test('an unpushed commit stays in Ready past the finished wait until Finish clears it', () => {
  const home = tmp('placement-unpushed');
  const old = committer({
    ended: new Date(NOW - 2 * 86400000),
    lastEvent: new Date(NOW - 2 * 86400000),
  });
  const [own] = placeWith([old], { home });
  assert.equal(own?.column, 'ready', 'two days on, still waiting on you');
  assert.equal(own.agents[0].clears_at, null, 'no timer');
  assert.deepEqual(
    placeWith([old], { home, tree: { merged: true } }),
    [],
    'merged: the old card goes',
  );
  markFinished(home, 'aaaaaaaa:ou-commit', NOW - 60000);
  assert.deepEqual(placeWith([old], { home }), [], 'cleared by Finish');
});

test('Ready to ship and PR open for an author’s commit hold with no timer, and Finish clears them', () => {
  const open = { number: 9, state: 'open', merged_at: null };
  for (const options of [{ tree: { unpushed: 0 } }, { pr: open }]) {
    const home = tmp('placement-holds');
    const old = committer({
      ended: new Date(NOW - 2 * 86400000),
      lastEvent: new Date(NOW - 2 * 86400000),
    });
    const [own] = placeWith([old], { home, ...options });
    assert.notEqual(own?.column, 'ready');
    assert.ok(own && ['ship', 'pr_open'].includes(own.column), 'two days on, still there');
    assert.equal(own.agents[0].clears_at, null, 'no timer');
    assert.deepEqual(placeWith([old], { home, ...options, tree: { merged: true } }), []);
    markFinished(home, 'aaaaaaaa:ou-commit', NOW - 60000);
    assert.deepEqual(placeWith([old], { home, ...options }), [], 'cleared by Finish');
  }
});

test('a PR number an author typed at finish counts once GitHub answered for it: open is PR open, closed is never PR open', () => {
  const typed = { result: { commit: 'c80964d9', branch: 'feat/x', pr: 5 } };
  const column = (info: unknown, tree: Partial<WorktreeFacts> = {}) => {
    const asked: number[] = [];
    return [ownCard(committer(typed), { info, asked, tree })?.column, asked] as const;
  };
  assert.deepEqual(column({ state: 'open' }), ['pr_open', [5]]);
  assert.deepEqual(column(null), ['ready', [5]], 'GitHub has not answered: a typo hides nothing');
  assert.deepEqual(column({ state: 'closed' }), ['ready', [5]], 'closed, unpushed');
  assert.deepEqual(column({ state: 'closed' }, { unpushed: 0 }), ['ship', [5]], 'closed, pushed');
  assert.deepEqual(column({ state: 'merged' }), ['done', [5]], 'merged: the merge paths decide');
  // nothing is asked for an author with no typed number, or one that is not waiting on you
  const asked: number[] = [];
  ownCard(committer(), { asked });
  ownCard(committer(typed), { asked, tree: { merged: true } });
  ownCard(committer({ state: 'stopped', ...typed }), { asked });
  assert.deepEqual(asked, []);
});

test('an agent parked on [review] splits by push state, like the other doors', () => {
  const parked = (options: Parameters<typeof placeWith>[1] = {}, over: Partial<LedgerAgent> = {}) =>
    ownCard(
      registered({
        name: 'ou-rev',
        state: 'waiting',
        review: true,
        repo: 'acme/widgets',
        branch: 'feat/x',
        ...over,
      }),
      options,
    )?.column;
  const open = { number: 9, state: 'open', merged_at: null };
  assert.equal(parked(), 'ready', 'not pushed');
  assert.equal(parked({ tree: { unpushed: 0 } }), 'ship', 'pushed, no PR');
  assert.equal(parked({ tree: { unpushed: null } }), 'ready', 'push not known');
  assert.equal(parked({ tree: null }), 'ready', 'no worktree fact');
  assert.equal(
    parked({ tree: { unpushed: 0 }, pr: undefined }),
    'ready',
    'GitHub has not answered',
  );
  assert.equal(parked({ pr: open }), 'pr_open', 'an open PR');
  assert.equal(
    parked({ tree: { unpushed: 0 }, info: { state: 'closed' } }, { result: { pr: 5 } }),
    'ship',
    'a closed PR is never PR open',
  );
  assert.equal(
    parked({ info: { state: 'open' } }, { result: { pr: 5 } }),
    'pr_open',
    'a typed PR GitHub says is open',
  );
});

test('a storyteller open on a PR that merged is left off the board, not parked in Ready (story-pr-7115)', () => {
  const story = (over: Partial<LedgerAgent> = {}) =>
    agent({
      name: 'story-pr-7115',
      kind: 'storyteller',
      state: 'waiting',
      review: true,
      repo: 'acme/widgets',
      branch: 'ADO-41650',
      pr: 7115,
      ...over,
    });
  const shown = (info: unknown, over: Partial<LedgerAgent> = {}) => {
    const asked: number[] = [];
    return [placeWith([story(over)], { tree: null, info, asked }).length, asked] as const;
  };
  assert.deepEqual(shown({ state: 'open' }), [1, [7115]], 'an open PR: parked in Ready as before');
  assert.deepEqual(shown(null), [1, [7115]], 'GitHub has not answered: still shown');
  assert.deepEqual(shown({ state: 'merged' }), [0, [7115]], 'merged: nothing left to review');
  assert.deepEqual(
    shown({ state: 'merged' }, { state: 'running', review: undefined }),
    [0, [7115]],
    'a story still being told for a merged PR',
  );
  assert.deepEqual(shown({ state: 'merged' }, { pr: null }), [1, []], 'no PR named: never asked');
  assert.deepEqual(
    shown({ state: 'merged' }, { kind: 'author' }),
    [1, []],
    'only a storyteller is hidden for a merged PR',
  );
});

test('an old author whose branch name is reused is not Ready: its commit must be the worktree’s tip', () => {
  const done = { column: 'done', why: 'committed c80964d' };
  assert.deepEqual(
    ownCard(committer(), { tree: { head: 'f'.repeat(40) } }),
    done,
    'a new worktree on the same branch name, with other commits',
  );
  assert.deepEqual(ownCard(committer(), { tree: { head: null } }), done, 'no tip known');
  // two authors on one branch: the one whose commit is the tip waits on you; the earlier one is Done
  const later = committer({ name: 'ou-later', result: { commit: 'c80964d9', branch: 'feat/x' } });
  const earlier = committer({
    name: 'ou-earlier',
    result: { commit: 'aaaaaaa1', branch: 'feat/x' },
  });
  const cards = placeWith([earlier, later]);
  assert.deepEqual(
    cards.map((one) => [one.title, one.column]),
    [
      ['ou-earlier', 'done'],
      ['ou-later', 'ready'],
    ],
  );
});

test('a finished author whose branch moved past its commit is Working until another run’s finished work carries the tip', () => {
  const tip = 'f'.repeat(40);
  const committer = (over: Partial<LedgerAgent> = {}) => onCard('ic_aaaaaaaaaaaa', over);
  const looks: string[][] = [];
  assert.deepEqual(ownCard(committer(), { tree: { head: tip }, moved: true, looks }), {
    column: 'working',
    why: 'committed c80964d, changed outside a run',
  });
  assert.deepEqual(looks, [['c80964d9', tip]], 'asked with the commit and the tip');
  // no run accounts for the tip: the card says so and offers Record as fix, with the tip and its worktree
  const [outside] = placeWith([committer()], { tree: { head: tip }, moved: true });
  assert.deepEqual(outside.outside, {
    sha: tip,
    branch: 'feat/x',
    repo: 'acme/widgets',
    path: '/wt/feat-x',
  });
  // a run of the branch still going accounts for it: Working still, but not "outside a run"
  const going = registered({
    name: 'ou-fixer',
    sid: 'bbbbbbbb',
    card: 'ic_aaaaaaaaaaaa',
    state: 'fixing',
    repo: 'acme/widgets',
    branch: 'feat/x',
    ended: null,
    lastEvent: new Date(NOW - 60000),
  });
  const covered = placeWith([committer(), going], { tree: { head: tip }, moved: true }).find(
    (one) => one.title === 'ou-commit',
  );
  assert.ok(covered);
  assert.equal(covered.column, 'checks');
  assert.equal(covered.outside, undefined);
  assert.equal(covered.agents[0].summary?.why, 'committed c80964d, branch moved on');
  // the same run under another card does not: the commit's own card has none
  const strayGoing = { ...going, card: 'ic_bbbbbbbbbbbb' };
  const [stray] = placeWith([committer(), strayGoing], { tree: { head: tip }, moved: true }).filter(
    (one) => one.title === 'ou-commit',
  );
  assert.equal(stray.column, 'working');
  assert.equal(stray.outside?.sha, tip);
  // no answer yet, or an answer of no: not this agent’s to wait on, as before
  assert.equal(ownCard(committer(), { tree: { head: tip }, moved: null })?.column, 'done');
  assert.equal(ownCard(committer(), { tree: { head: tip }, moved: false })?.column, 'done');
  // the tip is the commit: nothing is asked
  const untouched: string[][] = [];
  assert.equal(ownCard(committer(), { moved: true, looks: untouched })?.column, 'ready');
  assert.deepEqual(untouched, []);
  // another author's finished commit is the tip: its card carries it, and this one is Done (not Working for good)
  const rework = committer({
    name: 'ou-rework',
    card: undefined,
    result: { commit: tip.slice(0, 8), branch: 'feat/x' },
  });
  const asked: string[][] = [];
  assert.deepEqual(
    placeWith([committer(), rework], { tree: { head: tip }, moved: true, looks: asked }).map(
      (one) => [one.title, one.column],
    ),
    [
      ['ou-commit', 'done'],
      ['ou-rework', 'ready'],
    ],
  );
  assert.deepEqual(asked, [], 'a carried tip is not looked up');
  // with no timer: a Working card of this kind is kept until Finish, as Ready is
  const week = placeWith(
    [committer({ ended: new Date(NOW - 3 * 3600000), lastEvent: new Date(NOW - 3 * 3600000) })],
    { tree: { head: tip }, moved: true },
  );
  assert.equal(week[0]?.column, 'working');
  assert.equal(week[0]?.agents[0].clears_at ?? null, null);
});

test('a [review] agent whose branch moved past its commit is Working, and a no-PR open one still PR open', () => {
  const tip = 'f'.repeat(40);
  const open = { number: 9, state: 'open', merged_at: null };
  const parkedOn = (options: Parameters<typeof placeWith>[1]) =>
    placeWith(
      [
        committer({
          state: 'waiting',
          review: true,
          ended: new Date(NOW - 60000),
          lastEvent: new Date(NOW - 60000),
        }),
      ],
      options,
    )[0]?.column;
  assert.equal(parkedOn({ tree: { head: tip }, moved: true }), 'working');
  assert.equal(parkedOn({ tree: { head: tip }, moved: null }), 'ready');
  assert.equal(parkedOn({ tree: { head: tip, unpushed: 0 }, moved: true }), 'ship');
  assert.equal(parkedOn({ tree: { head: tip }, moved: true, pr: open }), 'pr_open');
});

test('a pending author stops waiting after the week Finish is kept for, so a purged Finish never brings it back', () => {
  const home = tmp('placement-unpushed-week');
  const week = 7 * 24 * 3600 * 1000;
  const endedAt = (when: number) => committer({ ended: new Date(when), lastEvent: new Date(when) });
  const [six] = placeWith([endedAt(NOW - 6 * 24 * 3600 * 1000)], { home });
  assert.equal(six?.column, 'ready', 'six days on');
  // finished a week and two minutes ago, cleared a minute later, and that entry purged by a later Finish
  const old = endedAt(NOW - week - 2 * 60000);
  markFinished(home, 'aaaaaaaa:ou-commit', NOW - week - 60000);
  markFinished(home, 'aaaaaaaa:someone-else', NOW);
  assert.equal(readFinished(home).has('aaaaaaaa:ou-commit'), false, 'purged');
  assert.deepEqual(
    placeWith([old], { home }),
    [],
    'past the week: not Ready, and its window long gone',
  );
});

test('a Ready author’s own card carries its branch’s worktree, for Review and Build story; a Done one does not', () => {
  const [own] = placeWith([committer()]);
  assert.equal(own.column, 'ready');
  assert.deepEqual(own.review, { branch: 'feat/x', path: '/wt/feat-x' });
  const [merged] = placeWith([committer()], { tree: { merged: true } });
  assert.equal(merged?.review ?? null, null, 'merged: nothing to review');
});

test('an acked failed run has no card of its own inside the finished wait; an unacked one does', () => {
  const broke = (over: Partial<LedgerAgent> = {}) =>
    agent({
      name: 'ou-broke',
      kind: 'helper',
      state: 'failed',
      repo: 'acme/widgets',
      ended: new Date(NOW - 60000),
      ...over,
    });
  assert.equal(place([broke()], []).length, 1);
  assert.deepEqual(place([broke({ acked: new Date(NOW - 30000) })], []), []);
});

test('an acked failed run is no line on its card and no longer holds it in Error; an unacked one still does', () => {
  const sessionCard = () =>
    card({
      kind: 'session',
      repo: 'acme/widgets',
      branch: 'feat/z',
      sessions: [{ id: 'cccccccc-1', status: 'idle' } as BoardCard['sessions'][number]],
    });
  const placed = (acked: boolean) => {
    const target = sessionCard();
    placeAgents(ctx(), [target], {
      agents: [
        registered({
          name: 'ou-broke',
          state: 'failed',
          card: 'ic_cccccccccccc',
          repo: 'acme/widgets',
          branch: 'feat/z',
          ended: new Date(NOW - 60000),
          ...(acked ? { acked: new Date(NOW - 30000) } : {}),
        }),
      ],
      pin: null,
      stored: [
        {
          id: 'ic_cccccccccccc',
          source: 'agent',
          state: 'open',
          attached: { repo: 'acme/widgets', branch: 'feat/z', at: '' },
        } as BacklogItem,
      ],
    });
    return target;
  };
  const columnWith = (target: BoardCard) =>
    columnOf({
      sessions: target.sessions,
      agents: target.agents,
      pr: null,
      story: null,
      building: false,
    });
  const unacked = placed(false);
  assert.equal(unacked.agents[0].state, 'failed');
  assert.equal(columnWith(unacked), 'error');
  const acked = placed(true);
  assert.deepEqual(nestedIn(acked), []);
  assert.notEqual(columnWith(acked), 'error');
});

test('an acked failed run on a backlog card is no line on it, and its chip reads stopped, not failed', () => {
  const item = { ...started('bl_aaaaaa111111', 'feat/ack') } as BacklogItem;
  const run = (acked: boolean) =>
    registered({
      name: 'ou-broke',
      state: 'failed',
      card: item.id,
      ended: new Date(NOW - 60000),
      ...(acked ? { acked: new Date(NOW - 30000) } : {}),
    });
  const linesOf = (acked: boolean) =>
    runViews([item], [run(acked)], NOW)
      .get(item.id)
      ?.map((one) => one.state);
  assert.deepEqual(linesOf(false), ['failed']);
  assert.equal(linesOf(true), undefined);
  const chip = (acked: boolean) =>
    agentLinks({ ...item, state: 'open' }, { agents: [run(acked)] })?.agent?.state;
  assert.equal(chip(false), 'failed');
  assert.equal(chip(true), 'stopped');
});

test('a question a later run of its kind has outlived is no line on the card and does not hold it in Waiting; a critic’s is judged the same way', () => {
  const item = { ...started('bl_aaaaaa111111', 'feat/stale') } as BacklogItem;
  const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60000);
  const asked = (name: string, kind: LedgerAgent['kind'], minutes: number) =>
    registered({ name, kind, state: 'waiting', card: item.id, started: minutesAgo(minutes) });
  const finished = (name: string, kind: LedgerAgent['kind'], minutes: number) =>
    registered({
      name,
      kind,
      state: 'done',
      card: item.id,
      started: minutesAgo(minutes),
      ended: minutesAgo(1),
    });
  const columnFor = (agents: LedgerAgent[]) =>
    columnOf({
      sessions: [],
      agents: (runViews([item], agents, NOW).get(item.id) ?? []).map((one) => ({ ...one })),
      pr: null,
      story: null,
      building: false,
    });
  // an author's question, with a later author finished done: the question is no line, so nothing waits
  const author = [asked('ou-asked', 'author', 120), finished('ou-later', 'author', 60)];
  assert.deepEqual(
    runViews([item], author, NOW)
      .get(item.id)
      ?.map((one) => one.name),
    ['ou-later'],
  );
  assert.notEqual(columnFor(author), 'waiting');
  // the same for a critic's question and a later critic
  const critic = [asked('ou-ask-critic', 'critic', 120), finished('ou-critic-2', 'critic', 60)];
  assert.deepEqual(
    runViews([item], critic, NOW)
      .get(item.id)
      ?.map((one) => one.name),
    ['ou-critic-2'],
  );
  // a later run of another kind says nothing about the question; one still running does not outlive it either
  const helper = [asked('ou-asked', 'author', 120), finished('ou-help', 'helper', 60)];
  assert.equal(columnFor(helper), 'waiting');
  const running = [
    asked('ou-asked', 'author', 120),
    registered({ name: 'ou-run', card: item.id, state: 'running', started: minutesAgo(60) }),
  ];
  assert.equal(
    runViews([item], running, NOW)
      .get(item.id)
      ?.some((one) => one.name === 'ou-asked'),
    true,
  );
});

test('a storyteller silent for 61 minutes leaves Working and holds no gate, one silent for 59 minutes stays', () => {
  const ago = (minutes: number) => new Date(NOW - minutes * 60000);
  const author = registered({
    name: 'ou-author',
    card: 'ic_cccccccccccc',
    state: 'done',
    started: ago(300),
    ended: ago(10),
    lastEvent: ago(10),
    result: { commit: 'abc1234' },
  });
  const storyteller = (silent: number) =>
    agent({
      name: 'story-x',
      kind: 'storyteller',
      card: 'ic_cccccccccccc',
      state: 'running',
      started: ago(300),
      lastEvent: ago(silent),
    });
  const live = place([author, storyteller(59)], []);
  assert.equal(live.length, 1);
  assert.equal(live[0].agents.find((one) => one.name === 'story-x')!.stale, false);
  assert.equal(live[0].agents.find((one) => one.name === 'story-x')!.gate?.kind, 'story');
  assert.equal(live[0].column, 'checks');
  const dead = place([author, storyteller(61)], []);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].agents.find((one) => one.name === 'story-x')!.stale, true);
  assert.equal(dead[0].agents.find((one) => one.name === 'story-x')!.gate, null);
  assert.equal(dead[0].column, 'done');
  // an author silent as long is not stale: only a storyteller has the hour cutoff
  const author61 = agent({
    name: 'ou-quiet',
    kind: 'author',
    card: 'ic_dddddddddddd',
    state: 'running',
    started: ago(300),
    lastEvent: ago(61),
  });
  assert.equal(place([author61], [])[0].column, 'working');
  assert.equal(place([author61], [])[0].agents[0].stale, false);
});

test('a work card with a failed agent lands in Error and says which agent failed, and since when', async () => {
  const { placeCards } = await import('../src/stages/cards.ts');
  const ended = new Date(NOW - 60000).toISOString();
  const work = card({
    agents: [{ name: 'ou-broke', state: 'failed', ended_at: ended }] as BoardCard['agents'],
  });
  placeCards([work], new Map());
  assert.equal(work.column, 'error');
  assert.equal(work.detail, 'ou-broke failed');
  assert.equal(work.since, ended);
});

test('two runs on a stored card nobody listed (any id, not only ic_) are one agent card; a run on an id nothing stores is its own', () => {
  const kept = { id: 'bl_storedagent1', source: 'agent', state: 'open' } as BacklogItem;
  const runs = [
    registered({ name: 'ou-one', card: kept.id, repo: 'acme/widgets', branch: 'feat/q' }),
    registered({ name: 'rv-one', kind: 'critic', card: kept.id, repo: 'acme/widgets' }),
  ];
  const added = place(runs, [], [], [kept]);
  assert.equal(added.length, 1);
  assert.deepEqual(
    added[0].agents.map((one) => one.name),
    ['ou-one', 'rv-one'],
  );
  const lone = place(runs, [], [], []);
  assert.equal(lone.length, 2);
});
