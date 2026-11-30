/** Implicit cards (ADR-27), the board shows an implicit card and its runs. Shared setup is in implicit-cards-helpers.ts. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from './helpers.ts';
import { idleBoards, stubBoard } from './board-stub.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { SID, agent, backlog, cardsOf, names, start } from './implicit-cards-helpers.ts';

after(idleBoards);

test('the board shows an ad-hoc author and its critic as one agent card', async () => {
  const home = tmp('implicit-board');
  const author = await start(
    home,
    'ou-adhoc',
    '--role',
    'author',
    '--repo',
    'acme/widgets',
    '--branch',
    'adhoc-x',
    '--task',
    'build it',
  );
  assert.equal((await agent(home, 'finish', 'ou-adhoc', '--commit', 'abc1234')).code, 0);
  assert.equal(
    (
      await agent(
        home,
        'start',
        'review-adhoc',
        '--role',
        'critic',
        '--card',
        author.card,
        '--task',
        'review',
      )
    ).code,
    0,
  );
  const cards = (await cardsOf(home)).filter((card) => card.kind !== 'session');
  const agentCards = cards.filter((card) => card.kind === 'agent');
  assert.equal(agentCards.length, 1, 'one card for the one piece of work');
  assert.deepEqual(agentCards[0].agents.map((one) => one.name).sort(), [
    'ou-adhoc',
    'review-adhoc',
  ]);
  assert.equal(agentCards[0].id, `agent:${SID}:ou-adhoc`);
  assert.equal(
    cards.some((card) => card.kind === 'backlog'),
    false,
  );
  assert.equal(statSync(home).isDirectory(), true);
});

test('Finish on the combined card clears the card’s other finished runs, so the critic does not come back as a card of its own', async () => {
  const home = tmp('implicit-finish');
  const author = await start(
    home,
    'ou-adhoc',
    '--role',
    'author',
    '--repo',
    'acme/widgets',
    '--branch',
    'adhoc-x',
    '--task',
    'build it',
  );
  assert.equal((await agent(home, 'finish', 'ou-adhoc', '--commit', 'abc1234')).code, 0);
  assert.equal(
    (
      await agent(
        home,
        'start',
        'review-adhoc',
        '--role',
        'critic',
        '--card',
        author.card,
        '--task',
        'review',
      )
    ).code,
    0,
  );
  assert.equal((await agent(home, 'finish', 'review-adhoc', '--findings', '0')).code, 0);
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('implicit-finish-live') });
  const board = stubBoard(home, () => new Date());
  const agentCards = async () =>
    (await board.snapshot()).lanes
      .flatMap((lane) => lane.cards)
      .filter((card) => card.kind === 'agent')
      .map((card) => [card.id, card.agents.map((one) => one.name).sort()]);
  assert.deepEqual(await agentCards(), [[`agent:${SID}:ou-adhoc`, ['ou-adhoc', 'review-adhoc']]]);
  board.finishAgent(SID, 'ou-adhoc');
  assert.deepEqual(await agentCards(), [], 'one Finish clears the piece of work');
});

test('a storyteller silent for a day takes nothing from the implicit card’s column, a fresh one holds it in Agent checks', async () => {
  const home = tmp('implicit-stale-storyteller');
  const author = await start(
    home,
    'ou-adhoc',
    '--role',
    'author',
    '--repo',
    'acme/widgets',
    '--branch',
    'adhoc-y',
    '--task',
    'build it',
  );
  assert.equal((await agent(home, 'finish', 'ou-adhoc', '--commit', 'abc1234')).code, 0);
  const column = async () =>
    (await cardsOf(home)).find((card) => card.kind === 'agent' && card.agents.length > 0)?.column;
  const before = await column();
  const teller = new AgentRegistry(home);
  teller.start({
    sid: SID,
    name: 'tell-old',
    kind: 'storyteller',
    task: 'tell the story',
    card: author.card,
    at: new Date(Date.now() - 36 * 3600 * 1000),
  });
  assert.equal(await column(), before, 'a dead storyteller holds nothing');
  teller.start({
    sid: SID,
    name: 'tell-new',
    kind: 'storyteller',
    task: 'tell the story',
    card: author.card,
    at: new Date(),
  });
  assert.equal(await column(), 'checks', 'a live one holds it');
});

test('agent start --replaces records the run it retries; a failed run leaves the board when the retry is done, and not for an unrelated helper', async () => {
  const home = tmp('implicit-replaces');
  const failed = await start(home, 'deploy-x', '--kind', 'helper', '--task', 'deploy it');
  assert.equal((await agent(home, 'finish', 'deploy-x', '--state', 'failed')).code, 0);
  // an unrelated helper of the same session that finished done later does not hide it
  await start(home, 'lookup-y', '--kind', 'helper', '--task', 'look');
  assert.equal((await agent(home, 'finish', 'lookup-y')).code, 0);
  assert.ok(names(await cardsOf(home)).includes('deploy-x'), 'still on the board');
  // the retry names it: while it runs the failure stays, once it is done the failure is gone
  await start(
    home,
    'deploy2-x',
    '--kind',
    'helper',
    '--task',
    'deploy it',
    '--replaces',
    'deploy-x',
  );
  const row = new AgentRegistry(home)
    .events()
    .find((one) => one.op === 'start' && one.name === 'deploy2-x');
  assert.equal(row?.replaces, 'deploy-x');
  assert.ok(names(await cardsOf(home)).includes('deploy-x'));
  assert.equal((await agent(home, 'finish', 'deploy2-x')).code, 0);
  assert.ok(!names(await cardsOf(home)).includes('deploy-x'), 'replaced by the retry');
  assert.ok(failed.card);
  // the run is still in the ledger
  assert.equal(
    new AgentRegistry(home).agents().some((one) => one.name === 'deploy-x'),
    true,
  );
  // a run cannot replace itself
  assert.notEqual(
    (
      await agent(
        home,
        'start',
        'deploy3-x',
        '--kind',
        'helper',
        '--task',
        't',
        '--replaces',
        'deploy3-x',
      )
    ).code,
    0,
  );
});

test('backlog drop of an implicit card takes its finished run off the board; the run stays in the ledger', async () => {
  const home = tmp('implicit-drop-board');
  const helper = await start(home, 'deploy-x', '--kind', 'helper', '--task', 'deploy it');
  assert.equal((await agent(home, 'finish', 'deploy-x', '--state', 'failed')).code, 0);
  assert.ok(names(await cardsOf(home)).includes('deploy-x'));
  assert.equal((await backlog(home, 'drop', helper.card)).code, 0);
  assert.ok(!names(await cardsOf(home)).includes('deploy-x'), 'the dropped card is off the board');
  assert.equal(
    new AgentRegistry(home).agents().some((one) => one.name === 'deploy-x'),
    true,
  );
});

test('a dropped backlog card takes its stopped run off the board too; the run stays in the ledger', async () => {
  const home = tmp('backlog-drop-board');
  const item = new BacklogStore(home).add({ title: 'Retell stories', repo: 'acme/widgets' });
  await start(home, 'retell-x', '--card', item.id, '--role', 'author', '--task', 'retell');
  assert.equal((await agent(home, 'finish', 'retell-x', '--state', 'stopped')).code, 0);
  assert.equal((await backlog(home, 'drop', item.id)).code, 0);
  assert.ok(!names(await cardsOf(home)).includes('retell-x'), 'the dropped card hides its run');
  assert.equal(
    new AgentRegistry(home).agents().some((one) => one.name === 'retell-x'),
    true,
  );
});
