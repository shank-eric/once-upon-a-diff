import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { claimAt, registerRuns, type AgentRun } from '@once-upon-a-diff/state/test/helpers';
import { Board, noPrWatcher, type PrWatcher } from '../src/index.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import {
  agentLinks,
  parseWorktrees,
  startedLinks,
} from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { registrySource } from '../src/sessions/sources.ts';
import { seenCheckout } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { branchKey, prKey } from '@once-upon-a-diff/terms/ids';
import type { ReviewSnapshot } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { BoardCard, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';

const NOW = new Date('2026-10-26T19:00:00Z');
/** while the fixtures' runs (2:30 PM ET, 10/26) were going */
const CLAIMED = '2026-10-26T18:35:00Z';

test('parseWorktrees reads the porcelain list: paths, branches, detached ones', () => {
  const text = [
    'worktree /dev/widgets',
    'HEAD aaaa',
    'branch refs/heads/main',
    '',
    'worktree /dev/widgets-worktrees/kill-inbox',
    'HEAD bbbb',
    'branch refs/heads/kill-inbox',
    '',
    'worktree /dev/widgets-worktrees/split',
    'HEAD cccc',
    'detached',
    '',
  ].join('\n');
  assert.deepEqual(parseWorktrees(text), [
    { path: '/dev/widgets', branch: 'main' },
    { path: '/dev/widgets-worktrees/kill-inbox', branch: 'kill-inbox' },
    { path: '/dev/widgets-worktrees/split', branch: null },
  ]);
});

/** 2:30 PM ET, 10/26, when the fixtures' runs start */
const STARTED = '2026-10-26T18:30:00Z';

/** The agents the runs register, as the board reads them. */
const agentsOf = (...runs: AgentRun[]) => registerRuns(tmp('links-agents'), ...runs).agents();

test('startedLinks: a worktree on the branch, a session in it, the agent whose run names the card, and a merge', () => {
  const home = tmp('links-unit');
  const store = new BacklogStore(home);
  const made = store.add({ title: 'Retire the inbox page?', repo: 'acme/widgets' });
  store.start(made.id, { branch: 'kill-inbox', by: 'Ou-Kill-Inbox' });
  const item = store.items()[0];
  const card = made.id;
  const facts = {
    worktrees: new Map([
      [
        'acme/widgets',
        [
          { path: '/dev/widgets', branch: 'main' },
          { path: '/dev/widgets-worktrees/kill-inbox', branch: 'kill-inbox' },
          { path: '/dev/widgets-worktrees/other', branch: 'other' },
        ],
      ],
    ]),
    sessions: [
      {
        id: 's1',
        title: 'the builder',
        cwd: '/dev/widgets-worktrees/kill-inbox/src',
        repo: 'acme/widgets',
        branch: null,
      },
      { id: 's2', title: 'elsewhere', cwd: '/dev/widgets', repo: 'acme/widgets', branch: 'main' },
      { id: 's3', title: 'other repo', cwd: '/x', repo: 'acme/gadgets', branch: 'kill-inbox' },
    ],
    agents: agentsOf(
      {
        sid: 'aaaaaaaa',
        name: 'ou-kill-inbox',
        kind: 'author',
        card,
        started: STARTED,
        beat: { n: 3, of: 6, step: 'code', note: 'removing', at: '2026-10-26T18:50:00Z' },
      },
      {
        sid: 'aaaaaaaa',
        name: 'ou-other',
        started: STARTED,
        beat: { n: 1, of: 6, step: 'read', at: '2026-10-26T18:40:00Z' },
      },
    ),
    merged: () => null,
  };
  const found = startedLinks(item, facts) as BoardStartedLinks;
  assert.deepEqual(found.worktrees, [
    { path: '/dev/widgets-worktrees/kill-inbox', name: 'kill-inbox' },
  ]);
  assert.deepEqual(found.sessions, [{ id: 's1', title: 'the builder' }]);
  assert.equal(found.agent?.name, 'ou-kill-inbox');
  assert.deepEqual(found.agent?.beat, { n: 3, of: 6, step: 'code', note: 'removing' });
  assert.equal(found.active, true);
  // merged: shown as merged, and no longer active
  const merged = startedLinks(item, {
    ...facts,
    merged: () => ({ at: null }),
  }) as BoardStartedLinks;
  assert.equal(merged.merged, true);
  assert.equal(merged.active, false);
  // nothing linked says so, as before
  const bare = store.add({ title: 'Lonely', repo: 'acme/widgets' });
  store.start(bare.id, { branch: 'lonely', by: 'someone' });
  const lonely = startedLinks(
    store.items().find((one) => one.id === bare.id) as never,
    facts,
  ) as BoardStartedLinks;
  assert.equal(lonely.active, false);
});

/** A repo (origin acme/widgets) with a worktree on `kill-inbox`, like <repo>-worktrees/kill-inbox, known to the board. */
function repoWithWorktree(home: string) {
  const parent = tmp('links-repo');
  const checkout = path.join(parent, 'widgets');
  mkdirSync(checkout);
  git(checkout, 'init', '-q', '-b', 'main');
  git(checkout, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  writeFileSync(path.join(checkout, 'a.txt'), 'a\n');
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-q', '-m', 'base');
  const trees = path.join(parent, 'widgets-worktrees');
  mkdirSync(trees);
  git(checkout, 'worktree', 'add', '-q', path.join(trees, 'kill-inbox'), '-b', 'kill-inbox');
  seenCheckout(home, 'acme/widgets', checkout);
  return checkout;
}

/** What a fake watcher knows, as the build reads it: one branch's PR, and PR 9's details. */
function snapshotSaying(branch: string, pr: unknown, info: unknown = null): ReviewSnapshot {
  return {
    infos: new Map(info ? [[prKey('acme/widgets', 9), { at: Infinity, info: info as never }]] : []),
    branches: new Map(
      pr === undefined
        ? []
        : [[branchKey('acme/widgets', branch), { answeredAt: Infinity, pr: pr as never }]],
    ),
    requested: [],
  };
}

function boardOf(home: string, now: Date, review: PrWatcher = noPrWatcher) {
  return new Board(home, new StoryStore({ home }), review, new Builds(home), {
    source: registrySource,
    now: () => now,
  });
}

const backlogCard = async (board: Board, id: string): Promise<BoardCard | undefined> =>
  (await board.snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((card) => card.backlog?.id === id);

test('the Retire-the-inbox case: a claimed, started card is one Working card with its agent, and is Ready (unmerged work, its critic skipped) when the agent finishes', async () => {
  const home = tmp('links-board');
  const sessions = tmp('links-sessions');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Retire the inbox page?', repo: 'acme/widgets' });
  const registry = registerRuns(home, {
    sid: '54736864',
    name: 'ou-kill-inbox',
    kind: 'author',
    card: item.id,
    task: 'remove the inbox',
    started: STARTED,
  });
  registry.beat('ou-kill-inbox', {
    n: 2,
    of: 6,
    step: 'plan',
    note: 'plan written',
    at: new Date('2026-10-26T18:40:00Z'),
  });
  registry.beat('ou-kill-inbox', {
    n: 3,
    of: 6,
    step: 'code',
    note: 'removing',
    at: new Date('2026-10-26T18:50:00Z'),
  });
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  repoWithWorktree(home);
  claimAt(store, item.id, 'ou-kill-inbox', CLAIMED);
  store.start(item.id, { branch: 'kill-inbox', repo: 'acme/widgets', by: 'ou-kill-inbox' });

  // one card: the backlog card itself, in Working, with the agent on it and no card for the agent
  const cardsOf = async (board: Board) =>
    (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  let cards = await cardsOf(boardOf(home, NOW));
  assert.equal(cards.filter((one) => one.kind === 'agent').length, 0);
  const only = cards.filter((one) => one.backlog?.id === item.id);
  assert.equal(only.length, 1);
  assert.equal(only[0].title, 'Retire the inbox page?');
  assert.equal(only[0].column, 'working');
  assert.deepEqual(only[0].agents[0].beat?.step, 'code');
  assert.equal(only[0].backlog?.started?.links?.agent?.name, 'ou-kill-inbox');

  // still one card two days on, while the agent is running
  const later = new Date(Date.now() + 2 * 24 * 3600 * 1000); // the start events are stamped with the real clock
  cards = await cardsOf(boardOf(home, later));
  assert.equal(cards.filter((one) => one.title === 'Retire the inbox page?').length, 1);
  assert.equal(cards.filter((one) => one.kind === 'agent').length, 0);

  // the agent finishes with unmerged work on its branch: the item is one Ready card, linked to the worktree and the agent
  registry.finish('ou-kill-inbox', {
    outcome: 'committed on kill-inbox',
    at: new Date('2026-10-26T19:30:00Z'),
  });
  // no critic has passed: the card is in Agent checks (a session starts one; Waiting is only for the user's questions) until one passes or the skip is recorded
  assert.equal((await backlogCard(boardOf(home, later), item.id))?.column, 'checks');
  store.skipCritic(item.id, true);
  const done = await backlogCard(boardOf(home, later), item.id);
  assert.equal(done?.column, 'ready');
  assert.equal(done?.backlog?.started?.links?.agent?.state, 'done');
  assert.deepEqual(
    done?.backlog?.started?.links?.worktrees.map((tree) => tree.name),
    ['kill-inbox'],
  );
});

test('a finished carded author on a branch with no work card: unpushed is Ready for review, pushed with no PR is Ready to ship, an open PR is PR open, unknown keeps Ready', async () => {
  const home = tmp('links-ready-doors');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-ready-sessions') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Retire the inbox page?', repo: 'acme/widgets' });
  const registry = registerRuns(home, {
    sid: '54736864',
    name: 'ou-kill-inbox',
    kind: 'author',
    card: item.id,
    task: 'remove the inbox',
    started: STARTED,
  });
  const checkout = repoWithWorktree(home);
  claimAt(store, item.id, 'ou-kill-inbox', CLAIMED);
  store.start(item.id, { branch: 'kill-inbox', repo: 'acme/widgets', by: 'ou-kill-inbox' });
  // every repo's built card waits for a critic: the doors below are for a card whose critic is skipped
  store.skipCritic(item.id, true);
  registry.finish('ou-kill-inbox', {
    outcome: 'committed on kill-inbox',
    at: new Date('2026-10-26T19:30:00Z'),
  });
  const later = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  const asked: number[] = [];
  const watcher = (answer: unknown, info: unknown = null): PrWatcher => ({
    ...noPrWatcher,
    branchPr: () => answer as never,
    kickInfo: (_repo, number) => {
      asked.push(number);
    },
    info: () => info as never,
    snapshot: () => snapshotSaying('kill-inbox', answer, info),
  });
  // the scanner fills its memory on a pass (the first snapshot starts it), so the board is read again once it is idle (the kicks that start it come in slices over several loop turns)
  const column = async (review: PrWatcher) => {
    const board = boardOf(home, later, review);
    await board.snapshot();
    await board.idle();
    return (await backlogCard(board, item.id))?.column;
  };
  const open = { number: 9, state: 'open', merged_at: null };
  // unpushed (the worktree's commits are on no remote ref)
  assert.equal(await column(watcher(null)), 'ready', 'unpushed, GitHub says no PR');
  assert.equal(await column(watcher(open)), 'pr_open', 'an open PR, pushed or not');
  // pushed: a remote ref holds the branch's tip
  git(checkout, 'update-ref', 'refs/remotes/origin/kill-inbox', 'kill-inbox');
  assert.equal(await column(watcher(null)), 'ship', 'pushed, GitHub says no PR');
  assert.equal(await column(watcher(undefined)), 'ready', 'pushed, GitHub not asked: unknown');
  assert.equal(await column(watcher(open)), 'pr_open', 'pushed with an open PR');
  const merged = await column(
    watcher({ number: 9, state: 'merged', merged_at: '2026-10-27T00:00:00Z' }),
  );
  assert.ok(
    !['ready', 'ship', 'pr_open'].includes(merged ?? ''),
    'a merged PR is the merge paths’, not a door',
  );
  assert.deepEqual(asked, [], 'no typed PR number: nothing asked for');
});

test('a claimed card (no start) is out of Backlog while the run that names it runs, and in Error when the run fails', async () => {
  const home = tmp('links-named');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-named-sessions') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Research the thing', repo: 'acme/widgets' });
  claimAt(store, item.id, 'ou-scout', CLAIMED);
  const registry = registerRuns(home, {
    sid: '54736864',
    name: 'ou-scout',
    kind: 'author',
    card: item.id,
    task: 'research',
    started: STARTED,
  });
  const cardsOf = async () =>
    (await boardOf(home, NOW).snapshot()).lanes.flatMap((lane) => lane.cards);
  const cards = await cardsOf();
  assert.equal(
    cards.some((one) => one.kind === 'agent'),
    false,
  );
  const mine = cards.find((one) => one.backlog?.id === item.id);
  assert.equal(mine?.column, 'working');
  assert.equal(mine?.agents[0].name, 'ou-scout');
  // it fails: the card is in Error, not marked tried
  registry.finish('ou-scout', {
    state: 'failed',
    outcome: 'gave up',
    at: new Date('2026-10-26T18:45:00Z'),
  });
  const back = await backlogCard(boardOf(home, NOW), item.id);
  assert.equal(back?.column, 'error');
  assert.equal(back?.backlog?.agent?.tried, false);
  assert.equal(back?.backlog?.agent?.links.agent?.name, 'ou-scout');
  // a task that names a card, for a reviewer or in passing, claims nothing; neither does a claim no run names
  const other = store.add({ title: 'Another card', repo: 'acme/widgets' });
  registerRuns(
    home,
    {
      sid: '54736864',
      name: 'review-x',
      kind: 'critic',
      task: `review card ${other.id} diff`,
      started: STARTED,
    },
    {
      sid: '54736864',
      name: 'ou-notes',
      task: `card ${other.id} then see ${item.id}`,
      started: STARTED,
    },
  );
  assert.equal((await backlogCard(boardOf(home, NOW), other.id))?.column, 'backlog');
  assert.equal(
    (await backlogCard(boardOf(home, NOW), other.id))?.backlog?.agent,
    null,
    'no agent owns it',
  );
});

test('a card whose run finished with nothing to show is Done for an hour and then gone, never back in Backlog', async () => {
  const home = tmp('links-research');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-research-sessions') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Look into it', repo: 'acme/widgets' });
  claimAt(store, item.id, 'ou-look', CLAIMED);
  registerRuns(home, {
    sid: '54736864',
    name: 'ou-look',
    kind: 'author',
    card: item.id,
    task: 'look',
    started: STARTED,
    now: { state: 'done', at: '2026-10-26T19:00:00Z', outcome: 'it is fine', notes: 'notes/x.md' },
  });
  const hour = 3600 * 1000;
  // the agent ended at 7:00 PM UTC (NOW): Done half an hour on, off the board two hours on
  assert.equal(
    (await backlogCard(boardOf(home, new Date(NOW.getTime() + 0.5 * hour)), item.id))?.column,
    'done',
  );
  assert.equal(
    await backlogCard(boardOf(home, new Date(NOW.getTime() + 2 * hour)), item.id),
    undefined,
  );
});

test('an open card on a branch (never started) whose author left no commit stays on the board while its PR is open, and an unbuilt one stays in Backlog', async () => {
  const home = tmp('links-open-branch');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-open-branch-sess') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Add the filter', repo: 'acme/widgets', branch: 'kill-inbox' });
  const planned = store.add({ title: 'Plan the thing', repo: 'acme/widgets', branch: 'plan-it' });
  registerRuns(home, {
    sid: '54736864',
    name: 'ou-filter',
    kind: 'author',
    card: item.id,
    task: 'filter',
    started: STARTED,
    now: { state: 'done', at: '2026-10-26T19:00:00Z', outcome: 'done' },
  });
  registerRuns(home, {
    sid: '54736865',
    name: 'plan-it',
    kind: 'author',
    card: planned.id,
    task: 'plan',
    started: STARTED,
    now: { state: 'done', at: '2026-10-26T19:00:00Z', outcome: 'planned' },
  });
  const open = { number: 9, state: 'open', merged_at: null };
  const watcher = {
    ...noPrWatcher,
    branchPr: () => open as never,
    snapshot: () => snapshotSaying('kill-inbox', open),
  };
  const later = new Date(NOW.getTime() + 5 * 3600 * 1000);
  const board = boardOf(home, later, watcher);
  assert.equal((await backlogCard(board, item.id))?.column, 'pr_open', 'open PR: not retired');
  assert.equal((await backlogCard(board, planned.id))?.column, 'backlog', 'planner only: Backlog');
});

test('a started card with no session, agent or worktree yet is a Backlog card', async () => {
  const home = tmp('links-unlinked');
  const sessions = tmp('links-sessions-u');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  repoWithWorktree(home);
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Not picked up', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'not-yet', repo: 'acme/widgets', by: 'nobody' });
  const card = await backlogCard(boardOf(home, new Date()), item.id);
  assert.equal(card?.column, 'backlog');
  assert.equal(card?.backlog?.started?.links?.active, false);
});

test('a merged branch shows merged, and an unlinked started card stays in Backlog after the day', async () => {
  const home = tmp('links-merged');
  const sessions = tmp('links-sessions2');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  repoWithWorktree(home);
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Retire the inbox page?', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'kill-inbox', repo: 'acme/widgets', by: 'nobody' });
  const lonely = store.add({ title: 'No trace', repo: 'acme/widgets' });
  store.start(lonely.id, { branch: 'no-trace', repo: 'acme/widgets', by: 'nobody' });
  const merged: PrWatcher = {
    ...noPrWatcher,
    branchPr: (_repo, branch) =>
      branch === 'kill-inbox'
        ? { number: 9, state: 'merged', merged_at: NOW.toISOString() }
        : undefined,
    snapshot: () =>
      snapshotSaying('kill-inbox', {
        number: 9,
        state: 'merged',
        merged_at: NOW.toISOString(),
      }),
  };
  const card = await backlogCard(boardOf(home, NOW, merged), item.id);
  assert.equal(card?.backlog?.started?.links?.merged, true);
  assert.equal(card?.backlog?.started?.links?.active, false);
  assert.equal(card?.backlog?.started?.links?.merged_at, NOW.toISOString());
  assert.equal(card?.column, 'done', 'merged work is a Done card, not a Backlog one');
  const later = new Date(Date.now() + 2 * 24 * 3600 * 1000); // the start events are stamped with the real clock
  assert.equal(await backlogCard(boardOf(home, later, merged), item.id), undefined);
  assert.equal((await backlogCard(boardOf(home, later, merged), lonely.id))?.column, 'backlog');
  assert.ok(await backlogCard(boardOf(home, NOW, merged), lonely.id), 'within the day it shows');
});

test('work fast-forwarded into the main checkout’s branch shows merged; a branch with no commits of its own does not', async () => {
  const home = tmp('links-ff');
  const sessions = tmp('links-sessions3');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  const checkout = repoWithWorktree(home);
  const tree = path.join(path.dirname(checkout), 'widgets-worktrees', 'kill-inbox');
  git(checkout, 'checkout', '-q', '-b', 'phone/live');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Retire the inbox page?', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'kill-inbox', repo: 'acme/widgets', by: 'nobody' });
  // created, nothing committed yet: its tip is in phone/live, but it is not merged work
  let card = await backlogCard(boardOf(home, NOW), item.id);
  assert.equal(card?.backlog?.started?.links?.merged, false);
  assert.equal(card?.backlog?.started?.links?.active, true);
  // a commit in the worktree, then fast-forwarded into the main checkout's branch
  writeFileSync(path.join(tree, 'b.txt'), 'b\n');
  git(tree, 'add', '.');
  git(tree, 'commit', '-q', '-m', 'work');
  card = await backlogCard(boardOf(home, NOW), item.id);
  assert.equal(card?.backlog?.started?.links?.merged, false, 'committed but not in phone/live yet');
  git(checkout, 'merge', '-q', '--ff-only', 'kill-inbox');
  card = await backlogCard(boardOf(home, NOW), item.id);
  assert.equal(card?.backlog?.started?.links?.merged, true);
  assert.equal(card?.backlog?.started?.links?.active, false);
  assert.ok(card?.backlog?.started?.links?.merged_at, 'dated by the branch tip’s commit');
  assert.equal(card?.column, 'done');
});

test('agentLinks: an open item is linked by the work run that names its card, and by nothing else', () => {
  const store = new BacklogStore(tmp('links-open'));
  const made = store.add({ title: 'Research a thing', repo: 'acme/widgets' });
  const run = (over: Partial<AgentRun> = {}): AgentRun => ({
    sid: 'aaaaaaaa',
    name: 'ou-kill-inbox',
    kind: 'author',
    task: 'research',
    started: STARTED,
    beat: { n: 2, of: 6, step: 'plan', at: '2026-10-26T18:40:00Z' },
    ...over,
  });
  const facts = (agents: AgentRun[]) => ({
    worktrees: new Map(),
    sessions: [],
    agents: agentsOf(...agents),
    merged: () => null,
  });
  // the task naming the id is not a link, and neither is a claim: no run names the card
  assert.equal(
    agentLinks(store.items()[0], facts([run({ task: `card ${made.id} research` })])),
    null,
  );
  claimAt(store, made.id, 'ou-kill-inbox', CLAIMED);
  assert.equal(agentLinks(store.items()[0], facts([run()])), null, 'a claim finds no run');
  // a run that names the card is its link, and a claim by another name changes nothing
  const found = agentLinks(store.items()[0], facts([run({ card: made.id })])) as BoardStartedLinks;
  assert.equal(found.agent?.name, 'ou-kill-inbox');
  assert.deepEqual(found.agent?.beat, { n: 2, of: 6, step: 'plan', note: '' });
  assert.equal(found.active, true);
  claimAt(store, made.id, 'ou-someone-else', CLAIMED);
  assert.equal(
    (agentLinks(store.items()[0], facts([run({ card: made.id })])) as BoardStartedLinks).agent
      ?.name,
    'ou-kill-inbox',
  );
  // a research run on the card is not its work
  assert.equal(
    agentLinks(store.items()[0], facts([run({ card: made.id, kind: 'research' })])),
    null,
  );
  // a finished agent still says who worked it, and is not active
  const done = agentLinks(
    store.items()[0],
    facts([
      run({
        card: made.id,
        task: 'go',
        now: { state: 'done', at: NOW, outcome: 'ok' } as AgentRun['now'],
        beat: undefined,
      }),
    ]),
  ) as BoardStartedLinks;
  assert.equal(done.agent?.state, 'done');
  assert.equal(done.active, false);
  // a started item is not an open item's link
  store.start(made.id, { branch: 'x' });
  assert.equal(agentLinks(store.items()[0], facts([run({ card: made.id })])), null);
});

test('a stored PR card whose PR merged long ago, or was closed, is not asked about again', async () => {
  const home = tmp('links-no-kick');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-no-kick-sessions') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Old PR', repo: 'acme/widgets' });
  store.link(item.id, { pr: 9 });
  const asked: number[] = [];
  const watcher = (info: unknown): PrWatcher => ({
    ...noPrWatcher,
    kickInfo: (_repo, number) => {
      asked.push(number);
    },
    info: () => info as never,
    snapshot: () => snapshotSaying('x', undefined, info),
  });
  const long = new Date(Date.parse('2026-10-26T19:00:00Z') + 400 * 24 * 3600 * 1000);
  await boardOf(home, new Date(NOW), watcher(null)).snapshot();
  assert.ok(
    asked.length > 0 && asked.every((num) => num === 9),
    'nothing known yet: GitHub is asked',
  );
  asked.length = 0;
  await boardOf(
    home,
    long,
    watcher({ number: 9, state: 'merged', merged_at: '2026-10-26T00:00:00Z', branch: 'x' }),
  ).snapshot();
  await boardOf(
    home,
    long,
    watcher({ number: 9, state: 'closed', merged_at: null, branch: 'x' }),
  ).snapshot();
  assert.deepEqual(asked, [], 'merged past the Done window, or closed: not asked again');
});

test('a failed author run followed by a done fixer is not Error, and an Error card still carries its story', async () => {
  const home = tmp('links-superseded');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: tmp('links-superseded-sessions'),
  });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Merge the types', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'types-merge', repo: 'acme/widgets', by: 'build-types-merge' });
  const author = {
    sid: '54736864',
    kind: 'author' as const,
    card: item.id,
    branch: 'types-merge',
    repo: 'acme/widgets',
  };
  registerRuns(
    home,
    {
      ...author,
      name: 'build-types-merge',
      task: 'merge',
      started: STARTED,
      now: { state: 'failed', at: '2026-10-26T18:40:00Z', outcome: 'gave up' },
    },
    {
      ...author,
      name: 'fix-types-merge',
      task: 'fix',
      started: '2026-10-26T18:45:00Z',
      now: { state: 'done', at: '2026-10-26T18:50:00Z', outcome: 'fixed' },
    },
  );
  localStory(home, 'local-types-merge', checkoutOf('widgets', 'types-merge'), 'types-merge', {
    built_at: '2026-10-26T18:55:00Z',
    card: item.id,
  });
  store.link(item.id, { story: 'local-types-merge' });
  const byStory = async () =>
    (await boardOf(home, NOW).snapshot()).lanes
      .flatMap((lane) => lane.cards)
      .find((one) => one.story?.id === 'local-types-merge');
  assert.equal((await byStory())?.column, 'ready');
  // with no fix round after it, the failed run holds the card in Error, which still carries its story
  registerRuns(home, {
    ...author,
    name: 'build-other',
    task: 'other',
    started: '2026-10-26T18:57:00Z',
    now: { state: 'failed', at: '2026-10-26T18:58:00Z', outcome: 'gave up' },
  });
  const failed = await byStory();
  assert.equal(failed?.column, 'error');
  assert.equal(failed?.story?.id, 'local-types-merge');
});

async function columnAfter(
  label: string,
  ...runs: Array<{ name: string; kind: 'author' | 'critic'; at: string; state: 'failed' | 'done' }>
) {
  const home = tmp(`links-${label}`);
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp(`links-${label}-sessions`) });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Merge the types', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'types-merge', repo: 'acme/widgets', by: 'build-types-merge' });
  for (const run of runs) {
    registerRuns(home, {
      sid: '54736864',
      kind: run.kind,
      card: item.id,
      branch: 'types-merge',
      repo: 'acme/widgets',
      name: run.name,
      task: 'work',
      started: run.at,
      now: { state: run.state, at: run.at, outcome: 'x' },
    });
  }
  localStory(home, `local-${label}`, checkoutOf('widgets', 'types-merge'), 'types-merge', {
    built_at: '2026-10-26T19:30:00Z',
    card: item.id,
  });
  store.link(item.id, { story: `local-${label}` });
  const card = (await boardOf(home, NOW).snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((one) => one.story?.id === `local-${label}`);
  return card?.column;
}

test('a restarted failed author after a done fixer stays in Error', async () => {
  const column = await columnAfter(
    'restart',
    { name: 'build-x', kind: 'author', at: '2026-10-26T18:00:00Z', state: 'failed' },
    { name: 'fix-x', kind: 'author', at: '2026-10-26T18:10:00Z', state: 'done' },
    { name: 'build-x', kind: 'author', at: '2026-10-26T18:20:00Z', state: 'failed' },
  );
  assert.equal(column, 'error');
});

test('a failed critic followed by a done fixer stays in Error', async () => {
  const column = await columnAfter(
    'critic',
    { name: 'critic-x', kind: 'critic', at: '2026-10-26T18:00:00Z', state: 'failed' },
    { name: 'fix-x', kind: 'author', at: '2026-10-26T18:10:00Z', state: 'done' },
  );
  assert.equal(column, 'error');
});

test('a started card whose only run is a finished plan author is not built: not Agent checks on the board', async () => {
  const home = tmp('links-plan-only');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('links-plan-sessions') });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Plan the worker', repo: 'acme/widgets' });
  const registry = registerRuns(home, {
    sid: '54736864',
    name: 'worker-plan',
    kind: 'author',
    card: item.id,
    task: 'plan it',
    started: STARTED,
  });
  repoWithWorktree(home);
  store.start(item.id, { branch: 'kill-inbox', repo: 'acme/widgets', by: 'worker-plan' });
  registry.state('worker-plan', { state: 'plan', outcome: 'plan written', sid: '54736864' });
  // the editor finishes it with no outcome: only the earlier plan state tells it was a plan
  registry.finish('worker-plan', { at: new Date('2026-10-26T19:30:00Z') });
  const card = await backlogCard(boardOf(home, new Date('2026-10-26T20:00:00Z')), item.id);
  assert.equal(card?.column, 'backlog');
});
