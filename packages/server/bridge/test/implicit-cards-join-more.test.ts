/** Implicit cards (ADR-27), joining by backlog, PR or branch, and the refusals. Shared setup is in implicit-cards-helpers.ts. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { runCli, tmp } from './helpers.ts';
import { idleBoards } from './board-stub.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { startRun } from '@once-upon-a-diff/core/features/runs/start-run';
import {
  AUTHOR,
  IMPLICIT,
  SID,
  agent,
  backlog,
  cardOf,
  cardsOf,
  env,
  rowsOf,
  start,
  startOut,
} from './implicit-cards-helpers.ts';

after(idleBoards);

test('an old run’s ic_ card that `card backfill` stored is the branch’s open card, and a start on its branch joins it', async () => {
  const home = tmp('join-legacy');
  const registry = new AgentRegistry(home);
  const started = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  registry.start({
    name: 'ou-old-recent',
    sid: SID,
    kind: 'author',
    task: 'old ou-old-recent',
    repo: 'acme/widgets',
    branch: 'feat-rec',
    card: 'ic_legacyrec001',
    at: started,
  });
  registry.finish('ou-old-recent', {
    sid: SID,
    outcome: 'done',
    at: new Date(started.getTime() + 60_000),
  });
  assert.equal(new BacklogStore(home).items().length, 0, 'no stored card yet');
  const backfilled = await runCli(home, ['card', 'backfill'], env);
  assert.equal(backfilled.code, 0, backfilled.stderr);
  assert.deepEqual(
    new BacklogStore(home).items().map((one) => [one.id, one.source]),
    [['ic_legacyrec001', 'agent']],
  );
  const [line, joined] = await startOut(
    home,
    'ou-new-rec',
    ...AUTHOR,
    '--branch',
    'feat-rec',
    '--task',
    'rework',
  );
  assert.equal(line.split(' ')[2], 'ic_legacyrec001');
  assert.match(joined, /^joined ic_legacyrec001 /);
  assert.equal(new BacklogStore(home).items().length, 1, 'no second card on the branch');
});

test('a start with --pr and no branch joins the card on the PR’s head branch', async () => {
  const home = tmp('join-pr');
  const first = await start(home, 'ou-one', ...AUTHOR, '--branch', 'feat-pr', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-one')).code, 0);
  const run = await startRun(
    home,
    {
      name: 'ou-two',
      sid: SID,
      role: 'author',
      repo: 'acme/widgets',
      pr: '7',
      cwd: tmp('join-pr-cwd'),
      task: 'rework',
    },
    { prHead: async () => 'feat-pr' },
  );
  assert.equal(run.card, first.card);
  assert.equal(run.joined?.card, first.card);
});

test('a fixer or critic with --branch and no --card joins the branch’s one open card: no new card, and it says which', async () => {
  const home = tmp('join-fixer');
  const first = await start(home, 'ou-one', ...AUTHOR, '--branch', 'feat-fx', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-one', '--commit', 'abc1234')).code, 0);
  const adds = rowsOf(home).filter((row) => row.op === 'add').length;
  const [line, joined] = await startOut(
    home,
    'fix-fx',
    '--role',
    'fixer',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-fx',
    '--task',
    'fix round',
  );
  assert.equal(line.split(' ')[2], first.card);
  assert.match(joined, new RegExp(`^joined ${first.card} `));
  assert.deepEqual(cardOf(home, 'fix-fx'), [first.card]);
  assert.equal(rowsOf(home).filter((row) => row.op === 'add').length, adds, 'no second card');
  const card = (await cardsOf(home)).find((one) => one.agents.some((one) => one.name === 'fix-fx'));
  assert.deepEqual(card?.agents.map((one) => one.name).sort(), ['fix-fx', 'ou-one']);
  // a critic on the same branch joins it too, and a branch with no open card is still refused
  const critic = await startOut(
    home,
    'review-fx',
    '--role',
    'critic',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-fx',
    '--task',
    'review',
  );
  assert.equal(critic[0].split(' ')[2], first.card);
  const none = await agent(
    home,
    'start',
    'fix-none',
    '--role',
    'fixer',
    '--branch',
    'feat-none',
    '--task',
    'x',
  );
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /--card/);
});

test('a fixer or critic start with --new-card is refused by name, not joined, and a joined one with --lane warns instead of naming --card', async () => {
  const home = tmp('join-fixer-flags');
  const first = await start(home, 'ou-fl', ...AUTHOR, '--branch', 'feat-fl', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-fl', '--commit', 'abc1234')).code, 0);
  const adds = rowsOf(home).filter((row) => row.op === 'add').length;
  const fixerArgs = [
    '--role',
    'fixer',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-fl',
    '--task',
    'x',
  ];
  const fresh = await agent(home, 'start', 'fix-nc', ...fixerArgs, '--new-card');
  assert.notEqual(fresh.code, 0);
  assert.match(fresh.stderr, /--new-card/);
  assert.equal(rowsOf(home).filter((row) => row.op === 'add').length, adds, 'no card made');
  const laned = await agent(home, 'start', 'fix-ln', ...fixerArgs, '--lane', 'x');
  assert.equal(laned.code, 0, laned.stderr);
  assert.match(laned.stderr, /--lane is ignored/);
  assert.doesNotMatch(laned.stderr, /--card/);
  assert.match(laned.stdout, new RegExp(`joined ${first.card} `));
  assert.doesNotMatch(laned.stdout, /--new-card/);
});

test('two open cards on one branch: agent start refuses and asks for --card, for a fixer and for a cardless author', async () => {
  const home = tmp('join-ambiguous');
  const store = new BacklogStore(home);
  const cardA = store.add({ title: 'One', repo: 'acme/widgets', branch: 'feat-two' });
  const cardB = store.add({ title: 'Two', repo: 'acme/widgets', branch: 'feat-two' });
  const adds = rowsOf(home).length;
  for (const args of [
    ['fix-two', '--role', 'fixer'],
    ['ou-two', ...AUTHOR],
  ]) {
    const done = await agent(
      home,
      'start',
      ...args,
      '--repo',
      'acme/widgets',
      '--branch',
      'feat-two',
      '--task',
      'x',
    );
    assert.notEqual(done.code, 0);
    assert.match(
      done.stderr,
      new RegExp(`2 open cards are on feat-two.*${cardA.id}.*${cardB.id}.*--card`),
    );
  }
  assert.equal(rowsOf(home).length, adds, 'nothing written');
  assert.deepEqual(new AgentRegistry(home).agents(), []);
  // naming the card says which
  const named = await start(home, 'fix-two', '--role', 'fixer', '--card', cardA.id, '--task', 'x');
  assert.equal(named.id.length > 0, true);
  assert.deepEqual(cardOf(home, 'fix-two'), [cardA.id]);
});

test('a second no-card start in the session hints on stderr how to make one card; stdout stays the id line, and the printed drop makes one card', async () => {
  const home = tmp('implicit-nudge');
  const first = await start(home, 'flag-adr-1', '--kind', 'helper', '--task', 'one');
  const quiet = await agent(
    home,
    'start',
    'flag-adr-0',
    '--kind',
    'helper',
    '--task',
    'other',
    '--sid',
    'ffff0000',
  );
  assert.equal(quiet.stderr, '', 'another session gets no hint');
  const done = await agent(home, 'start', 'flag-adr-2', '--kind', 'helper', '--task', 'two');
  assert.equal(done.code, 0, done.stderr);
  const second = done.stdout.trim().split(' ');
  assert.equal(second.length, 3, 'stdout is the single id line');
  assert.match(second[2], IMPLICIT);
  assert.notEqual(second[2], first.card);
  assert.match(
    done.stderr,
    new RegExp(`once-upon backlog drop ${second[2]} --into ${first.card}`),
    'the hint names the new card and the earlier one',
  );
  // a start that names its card, or asks for another, hints nothing
  const named = await agent(
    home,
    'start',
    'flag-adr-3',
    '--role',
    'helper',
    '--card',
    first.card,
    '--task',
    'three',
  );
  assert.equal(named.stderr, '');
  const fresh = await agent(
    home,
    'start',
    'flag-adr-4',
    '--kind',
    'helper',
    '--new-card',
    '--task',
    'four',
  );
  assert.equal(fresh.stderr, '');
  // running the printed command leaves the new card with no runs: both runs are on the earlier card
  const merged = await backlog(home, 'drop', second[2], '--into', first.card);
  assert.equal(merged.code, 0, merged.stderr);
  assert.deepEqual(
    [
      cardOf(home, 'flag-adr-1')[0],
      new AgentRegistry(home).agents().find((one) => one.name === 'flag-adr-2')?.card,
    ],
    [first.card, first.card],
  );
});
