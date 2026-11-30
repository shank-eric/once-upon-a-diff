/**
 * One piece of work, one card (bl_mwe3xfg6b0c05a). Work and its card are joined when the card is written (`backlog add --branch`
 * adopts an implicit card with a run open on that branch), and `backlog drop` of a card with an open run is refused unless `--into` moves the runs to another card.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers.ts';
import {
  REPO,
  add,
  adhoc,
  agent,
  backlog,
  boardOf,
  cardsOf,
  idleBoards,
  mine,
  names,
  rows,
  start,
} from './duplicate-cards-helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { cardRunProblems } from '@once-upon-a-diff/state/queues/backlog/phase';
import { strictAgentEvent } from '@once-upon-a-diff/contracts/files/strict';

// a snapshot starts git looks in the background: wait them out so no child process or timer outlives the file (the leak guard)
after(idleBoards);

test('backlog drop refuses a card with an open run and names --into; nothing is written', async () => {
  const home = tmp('dup-drop-refused');
  const open = await add(home, 'Has an open run', 'dup-b');
  assert.equal((await backlog(home, 'claim', open, '--agent', 'ou-y')).code, 0);
  assert.equal(
    (await agent(home, 'start', 'ou-y', '--role', 'author', '--card', open, '--task', 't')).code,
    0,
  );
  const before = rows(home).length;
  const runsBefore = new AgentRegistry(home).events().length;
  const refused = await backlog(home, 'drop', open);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /--into/);
  assert.match(refused.stderr, /open run/);
  assert.equal(rows(home).length, before, 'backlog.jsonl is as it was');
  assert.equal(new AgentRegistry(home).events().length, runsBefore);
});

test('a card whose runs are all over drops with no --into: a failed author, a finished critic, and the board Drop', async () => {
  const home = tmp('dup-drop-over');
  const failed = await add(home, 'The author failed', 'dup-a');
  assert.equal((await backlog(home, 'claim', failed, '--agent', 'ou-f')).code, 0);
  assert.equal(
    (await agent(home, 'start', 'ou-f', '--role', 'author', '--card', failed, '--task', 't')).code,
    0,
  );
  assert.equal(
    (await agent(home, 'finish', 'ou-f', '--state', 'failed', '--outcome', 'no luck')).code,
    0,
  );
  const dropped = await backlog(home, 'drop', failed);
  assert.equal(dropped.code, 0, dropped.stderr);
  const critic = await add(home, 'Has a finished critic', 'dup-b');
  assert.equal(
    (await agent(home, 'start', 'review-x', '--role', 'critic', '--card', critic, '--task', 'r'))
      .code,
    0,
  );
  assert.equal((await agent(home, 'finish', 'review-x', '--findings', '0')).code, 0);
  const viaBoard = await add(home, 'Dropped from the board', 'dup-c');
  assert.equal((await backlog(home, 'claim', viaBoard, '--agent', 'ou-g')).code, 0);
  assert.equal(
    (await agent(home, 'start', 'ou-g', '--role', 'author', '--card', viaBoard, '--task', 't'))
      .code,
    0,
  );
  assert.equal(
    (await agent(home, 'finish', 'ou-g', '--state', 'failed', '--outcome', 'stuck')).code,
    0,
  );
  assert.equal(boardOf(home).dropBacklog(viaBoard, 'board').state, 'dropped');
  assert.equal((await backlog(home, 'drop', critic)).code, 0);
  const states = new BacklogStore(home).items().map((one) => one.state);
  assert.deepEqual(states, ['dropped', 'dropped', 'dropped']);
});

test('backlog drop refuses an implicit card with an open run, and takes one whose runs are all finished', async () => {
  const home = tmp('dup-drop-implicit');
  const live = await start(home, 'a-scout', '--kind', 'research', '--task', 'look');
  const refused = await backlog(home, 'drop', live.card);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /--into/);
  assert.equal(new BacklogStore(home).listed().length, 0, 'not adopted, not dropped');
  assert.equal((await agent(home, 'finish', 'a-scout')).code, 0);
  const done = await backlog(home, 'drop', live.card);
  assert.equal(done.code, 0, done.stderr);
});

test('the board Drop button refuses a card that has runs the same way', async () => {
  const home = tmp('dup-button');
  const id = await add(home, 'Has a run', 'dup-a');
  assert.equal((await backlog(home, 'claim', id, '--agent', 'ou-x')).code, 0);
  assert.equal(
    (await agent(home, 'start', 'ou-x', '--role', 'author', '--card', id, '--task', 't')).code,
    0,
  );
  const board = boardOf(home);
  assert.throws(() => board.dropBacklog(id, 'board'), /--into/);
  assert.equal(new BacklogStore(home).items()[0].state, 'open');
  const empty = await add(home, 'No runs', 'dup-c');
  assert.equal(board.dropBacklog(empty, 'board').state, 'dropped');
});

test('backlog drop --into moves every run, finished and earlier ones too, onto the other card and the board shows one card', async () => {
  const home = tmp('dup-into');
  const source = await add(home, 'The duplicate', 'dup-a');
  const target = await add(home, 'The real card', 'dup-a');
  assert.equal((await backlog(home, 'claim', source, '--agent', 'ou-src')).code, 0);
  // an author restarted under its name (an earlier run), a finished critic, and a run still going
  for (const task of ['one', 'two']) {
    assert.equal(
      (await agent(home, 'start', 'ou-src', '--role', 'author', '--card', source, '--task', task))
        .code,
      0,
    );
    if (task === 'one') {
      assert.equal((await agent(home, 'finish', 'ou-src')).code, 0);
    }
  }
  assert.equal(
    (await agent(home, 'start', 'review-src', '--role', 'critic', '--card', source, '--task', 'r'))
      .code,
    0,
  );
  assert.equal((await agent(home, 'finish', 'review-src', '--findings', '0')).code, 0);
  const eventsBefore = new AgentRegistry(home).events().length;

  const moved = await backlog(home, 'drop', source, '--into', target);
  assert.equal(moved.code, 0, moved.stderr);
  assert.match(moved.stdout, new RegExp(`${source} dropped`));
  assert.match(moved.stdout, /moved 3 runs/);
  const agents = new AgentRegistry(home).agents();
  const runs = agents.flatMap((one) => [...(one.earlier ?? []), one]);
  assert.equal(runs.length, 3);
  assert.ok(runs.every((one) => one.card === target));
  const events = new AgentRegistry(home).events();
  const cardEvents = events.slice(eventsBefore);
  assert.equal(cardEvents.length, 3);
  assert.ok(cardEvents.every((one) => one.op === 'card' && one.card === target && one.run));
  for (const one of cardEvents) {
    assert.deepEqual(strictAgentEvent({ v: 1, ...one }), []);
  }
  const store = new BacklogStore(home);
  assert.equal(store.items().find((one) => one.id === source)?.state, 'dropped');
  assert.deepEqual(cardRunProblems(store.items(), agents, Date.now()), []);
  // one card with every run on it
  const cards = await cardsOf(home);
  assert.equal(mine(cards, source).length, 0);
  const found = mine(cards, target);
  assert.equal(found.length, 1);
  assert.deepEqual(names(found[0]), ['ou-src', 'review-src']);
  // the move is no run's own doing: the run is not alive for it
  assert.equal(agents.find((one) => one.name === 'ou-src')?.state, 'running');
  // again: nothing left on the dropped card, and a dropped card cannot be dropped into
  assert.notEqual((await backlog(home, 'drop', source, '--into', target)).code, 0);
});

test('backlog drop --into refuses itself, an unknown card, a dropped or landed one and another repo; into an implicit card needs no adopt', async () => {
  const home = tmp('dup-into-refused');
  const source = await add(home, 'Source', 'dup-a');
  assert.equal((await backlog(home, 'claim', source, '--agent', 'ou-src')).code, 0);
  assert.equal(
    (await agent(home, 'start', 'ou-src', '--role', 'author', '--card', source, '--task', 't'))
      .code,
    0,
  );
  const gone = await add(home, 'Gone', 'dup-b');
  assert.equal((await backlog(home, 'drop', gone)).code, 0);
  const landed = await add(home, 'Landed', null);
  assert.equal((await backlog(home, 'start', landed, '--branch', 'dup-c')).code, 0);
  assert.equal((await backlog(home, 'done', landed, '--sha', 'abc1234')).code, 0);
  const elsewhere = await add(home, 'Elsewhere', 'dup-d', 'acme/gadgets');
  for (const [target, why] of [
    [source, /itself|same card/],
    ['bl_nosuchcard12', /no (such )?(card|backlog item)/],
    [gone, /dropped/],
    [landed, /landed|done/],
    [elsewhere, /repo/],
  ] as const) {
    const refused = await backlog(home, 'drop', source, '--into', target);
    assert.notEqual(refused.code, 0, target);
    assert.match(refused.stderr, why, target);
  }
  assert.equal(new BacklogStore(home).items().find((one) => one.id === source)?.state, 'open');
  // an implicit card takes the runs with no adopt
  const helper = await start(home, 'a-scout', '--kind', 'helper', '--repo', REPO, '--task', 'look');
  const into = await backlog(home, 'drop', source, '--into', helper.card);
  assert.equal(into.code, 0, into.stderr);
  assert.equal(
    new AgentRegistry(home).agents().find((one) => one.name === 'ou-src')?.card,
    helper.card,
  );
  assert.equal(
    new BacklogStore(home).listed().some((one) => one.id === helper.card),
    false,
  );
});

test('an implicit card dropped into another moves its runs and is not adopted', async () => {
  const home = tmp('dup-into-implicit');
  const target = await add(home, 'The card', 'dup-other');
  const implicitId = await adhoc(home, 'dup-a');
  const moved = await backlog(home, 'drop', implicitId, '--into', target);
  assert.equal(moved.code, 0, moved.stderr);
  assert.equal(
    new BacklogStore(home).listed().some((one) => one.id === implicitId),
    false,
  );
  const found = mine(await cardsOf(home), target);
  assert.equal(found.length, 1);
  assert.deepEqual(names(found[0]), ['ou-dup', 'review-dup']);
});
