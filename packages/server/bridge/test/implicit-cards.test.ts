/**
 * Implicit cards (ADR-27): work that did not start in the backlog is its own card, and the card lives in agents.jsonl only. A start
 * with no `--card` stores a `bl_` card (source agent) and names it on its start row, a restart of the same name
 * goes on it, a critic of that work names it, and `backlog adopt` makes it a real card with the same id.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { runCli, tmp, writeJson } from './helpers.ts';
import { Board, noPrWatcher } from '@once-upon-a-diff/board/board/index';
import { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { startRun } from '@once-upon-a-diff/core/features/runs/start-run';
import { registrySource } from '@once-upon-a-diff/board/sessions/sources';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';

const SID = 'abcdef01';
const env = { CLAUDE_CODE_SESSION_ID: `${SID}-1111-4222-8333-444444444444` };
const IMPLICIT = /^bl_[a-z0-9]{6,24}$/;

const agent = (home: string, ...args: string[]) => runCli(home, ['agent', ...args], env);
const backlog = (home: string, ...args: string[]) => runCli(home, ['backlog', ...args], env);
/** `agent start` as the CLI answers it: id, run and, for an implicit card, its id. */
const start = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  const [id, run, card] = done.stdout.trim().split('\n')[0].split(' ');
  return { id, run, card };
};
const cardOf = (home: string, name: string) =>
  new AgentRegistry(home)
    .events()
    .filter((one) => one.op === 'start' && one.name === name)
    .map((one) => one.card);

/** The rows of backlog.jsonl, as written. */
const rowsOf = (home: string): Array<Record<string, unknown>> => {
  const file = path.join(home, 'backlog.jsonl');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
};

test('a start with no card stores one bl_ card (one add row, source agent), puts its id on the run row and prints it after the run id', async () => {
  const home = tmp('implicit-mint');
  const first = await start(home, 'look-it-up', '--kind', 'research', '--task', 'look it up');
  assert.match(first.card, IMPLICIT);
  assert.deepEqual(cardOf(home, 'look-it-up'), [first.card]);
  const [row, ...rest] = rowsOf(home);
  assert.equal(rest.length, 0);
  assert.equal(row.op, 'add');
  assert.equal(row.id, first.card);
  assert.equal(row.source, 'agent');
  assert.equal(row.title, 'look it up');
  // the same for a helper and an author, each its own card; the author's carries its branch
  const helper = await start(home, 'a-helper', '--kind', 'helper', '--task', 'help');
  const author = await start(
    home,
    'ou-adhoc',
    '--role',
    'author',
    '--branch',
    'adhoc',
    '--task',
    'build',
  );
  assert.notEqual(helper.card, first.card);
  assert.notEqual(author.card, helper.card);
  const stored = new BacklogStore(home).items();
  assert.deepEqual(
    stored.map((item) => [item.id, item.source]),
    [first.card, helper.card, author.card].map((id) => [id, 'agent']),
  );
  assert.equal(stored[2].branch, 'adhoc');
  assert.equal(new BacklogStore(home).listed().length, 0, 'nothing lists a card an agent made');
});

test('a refused start leaves one idle agent card, and no branch stamp on a card the start did not make', async () => {
  const home = tmp('implicit-refused');
  const card = (await backlog(home, 'add', 'A card', '--repo', 'acme/widgets')).stdout.split(
    ' ',
  )[0];
  assert.equal(
    (await agent(home, 'start', 'ou-first', '--role', 'author', '--card', card, '--task', 'one'))
      .code,
    0,
  );
  const second = await agent(
    home,
    'start',
    'ou-second',
    '--role',
    'author',
    '--card',
    card,
    '--task',
    'two',
    '--sid',
    'bbbbbbb2',
  );
  assert.notEqual(second.code, 0);
  assert.deepEqual(
    rowsOf(home).map((row) => row.op),
    ['add'],
    'the card was not stamped or linked by the refused start',
  );
  // an author with no card and no branch is refused before anything is stored
  const none = await agent(home, 'start', 'ou-none', '--role', 'author', '--task', 'three');
  assert.notEqual(none.code, 0);
  assert.equal(rowsOf(home).length, 1);
});

test('a restart of the same name goes on its implicit card, and --new-card mints another', async () => {
  const home = tmp('implicit-reuse');
  const first = await start(home, 'a-helper', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'a-helper')).code, 0);
  const again = await start(home, 'a-helper', '--task', 'two');
  assert.equal(again.card, first.card, 'a follow-up is the same piece of work');
  assert.equal((await agent(home, 'finish', 'a-helper')).code, 0);
  const fresh = await start(home, 'a-helper', '--new-card', '--task', 'three');
  assert.notEqual(fresh.card, first.card);
  assert.match(fresh.card, IMPLICIT);
});

test('a critic of ad-hoc work names its card, which needs a branch; a critic with no card is still refused', async () => {
  const home = tmp('implicit-critic');
  const author = await start(
    home,
    'ou-adhoc',
    '--role',
    'author',
    '--branch',
    'adhoc-x',
    '--task',
    'build it',
  );
  assert.equal((await agent(home, 'finish', 'ou-adhoc')).code, 0);
  // thirty minutes or a day later, the card still takes its critic
  const critic = await agent(
    home,
    'start',
    'review-adhoc',
    '--role',
    'critic',
    '--card',
    author.card,
    '--task',
    'review',
  );
  assert.equal(critic.code, 0, critic.stderr);
  const [row] = new AgentRegistry(home).events().filter((one) => one.name === 'review-adhoc');
  assert.equal(row.card, author.card);
  assert.equal(row.branch, 'adhoc-x', 'the card’s branch is the critic’s');
  const none = await agent(home, 'start', 'review-none', '--kind', 'critic', '--task', 'review');
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /--card/);
});

test('a critic or storyteller on a card with no branch is refused, whether the card is implicit or in the backlog', async () => {
  const home = tmp('implicit-nobranch');
  const helper = await start(home, 'a-scout', '--kind', 'helper', '--task', 'look');
  const noBranch = await agent(
    home,
    'start',
    'review-x',
    '--role',
    'critic',
    '--card',
    helper.card,
    '--task',
    'review',
  );
  assert.notEqual(noBranch.code, 0);
  assert.match(noBranch.stderr, /no branch/);
  const story = await agent(
    home,
    'start',
    'tell-x',
    '--role',
    'storyteller',
    '--card',
    helper.card,
    '--task',
    'story',
  );
  assert.notEqual(story.code, 0);
  assert.match(story.stderr, /no branch/);
  // the kind alone (no --role) is checked the same way: no card is refused, and a card with no branch has nothing to tell
  const bareKind = await agent(home, 'start', 'tell-y', '--kind', 'storyteller', '--task', 'story');
  assert.notEqual(bareKind.code, 0);
  assert.match(bareKind.stderr, /--card/);
  const kindNoBranch = await agent(
    home,
    'start',
    'tell-z',
    '--kind',
    'storyteller',
    '--card',
    helper.card,
    '--task',
    'story',
  );
  assert.notEqual(kindNoBranch.code, 0);
  assert.match(kindNoBranch.stderr, /--kind is not taken with --card/);
  const card = new BacklogStore(home).add({ title: 'Open card', repo: 'acme/widgets' });
  const open = await agent(
    home,
    'start',
    'review-y',
    '--role',
    'critic',
    '--card',
    card.id,
    '--task',
    'review',
  );
  assert.notEqual(open.code, 0);
  assert.match(open.stderr, /no branch/);
});

test('a typed --card ic_ id that no run minted is refused, and an author with a role needs a card or a branch', async () => {
  const home = tmp('implicit-typo');
  const typo = await agent(
    home,
    'start',
    'x',
    '--role',
    'helper',
    '--card',
    'ic_abcdef123456',
    '--task',
    'x',
  );
  assert.notEqual(typo.code, 0);
  assert.match(typo.stderr, /no backlog card/);
  const bare = await agent(home, 'start', 'ou-bare', '--role', 'author', '--task', 'build');
  assert.notEqual(bare.code, 0);
  assert.match(bare.stderr, /--branch/);
  // so is an author with the old --kind and no branch (the flip: every run on work has a card)
  const old = await agent(home, 'start', 'ou-old', '--kind', 'author', '--task', 'build');
  assert.notEqual(old.code, 0);
  assert.match(old.stderr, /--branch/);
});

test('backlog list hides implicit cards; --implicit lists the live ones and --all marks every one', async () => {
  const home = tmp('implicit-list');
  new BacklogStore(home).add({ title: 'A real card', repo: 'acme/widgets' });
  const live = await start(home, 'a-live', '--kind', 'helper', '--task', 'working on a thing');
  const over = await start(home, 'a-over', '--kind', 'helper', '--task', 'all done');
  assert.equal((await agent(home, 'finish', 'a-over')).code, 0);
  const plain = (await backlog(home, 'list')).stdout;
  assert.match(plain, /A real card/);
  assert.doesNotMatch(plain, /ic_/);
  const only = (await backlog(home, 'list', '--implicit')).stdout;
  assert.match(only, new RegExp(live.card));
  assert.doesNotMatch(only, new RegExp(over.card));
  assert.doesNotMatch(only, /A real card/);
  const all = (await backlog(home, 'list', '--implicit', '--all')).stdout;
  assert.match(all, new RegExp(over.card));
  const everything = (await backlog(home, 'list', '--all')).stdout;
  assert.match(everything, /A real card/);
  assert.match(everything, new RegExp(live.card));
  assert.match(everything, /implicit/);
  const shown = JSON.parse((await backlog(home, 'show', live.card)).stdout);
  assert.equal(shown.id, live.card);
  assert.equal(shown.implicit, true);
  assert.equal(shown.title, 'working on a thing');
  const edit = await backlog(home, 'hold', live.card);
  assert.notEqual(edit.code, 0);
  assert.match(edit.stderr, /adopt/);
});

test('backlog adopt writes one add with the same id and the runs now name a real card', async () => {
  const home = tmp('implicit-adopt');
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
    'build the thing with more detail',
  );
  assert.deepEqual(
    rowsOf(home).map((row) => [row.op, row.source]),
    [['add', 'agent']],
    'the start stored the card, hidden from the lists',
  );
  const adopted = await backlog(home, 'adopt', author.card);
  assert.equal(adopted.code, 0, adopted.stderr);
  const events = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((event) => event.op),
    ['add', 'link', 'start'],
    'the stored add (no second one), the link that lists it, and the start a card with a branch gets',
  );
  assert.equal(events[0].id, author.card);
  assert.equal(events[0].title, 'build the thing with more detail');
  assert.equal(events[0].repo, 'acme/widgets');
  assert.equal(events[0].branch, 'adhoc-x');
  assert.equal(events[1].source, 'backlog');
  assert.equal(events[2].branch, 'adhoc-x');
  const [item] = new BacklogStore(home).items();
  assert.equal(item.id, author.card);
  assert.equal(item.state, 'started', 'work under way: no Assign');
  // it is a card now: listed, no longer implicit, and the run is still its run
  assert.match((await backlog(home, 'list', '--all')).stdout, new RegExp(author.card));
  assert.equal((await backlog(home, 'list', '--implicit')).stdout.includes(author.card), false);
  assert.equal(new AgentRegistry(home).agents()[0].card, author.card);
  // adopting again, a real card or an unknown id is refused
  assert.match((await backlog(home, 'adopt', author.card)).stderr, /already a card/);
  assert.match((await backlog(home, 'adopt', 'ic_nosuchcard12')).stderr, /no (such )?card/);
  // a card that was adopted and then dropped takes no more runs (the backlog is asked first). It has a run, so a bare drop is
  // refused and its run moves to another card with --into
  assert.match((await backlog(home, 'drop', author.card)).stderr, /--into/);
  const other = (await backlog(home, 'add', 'Another card', '--repo', 'acme/widgets')).stdout.split(
    ' ',
  )[0];
  assert.equal((await backlog(home, 'drop', author.card, '--into', other)).code, 0);
  const late = await agent(
    home,
    'start',
    'review-late',
    '--role',
    'critic',
    '--card',
    author.card,
    '--task',
    'review',
  );
  assert.notEqual(late.code, 0);
  assert.match(late.stderr, /dropped/);
});

test('backlog drop takes an implicit card directly, with no adopt first', async () => {
  const home = tmp('implicit-drop');
  const helper = await start(home, 'deploy-x', '--kind', 'helper', '--task', 'deploy it');
  // a run still going is refused (it would be left on no card); a finished one is taken with its card
  assert.match((await backlog(home, 'drop', helper.card)).stderr, /--into/);
  assert.equal((await agent(home, 'finish', 'deploy-x')).code, 0);
  const dropped = await backlog(home, 'drop', helper.card);
  assert.equal(dropped.code, 0, dropped.stderr);
  assert.match(dropped.stdout, new RegExp(`${helper.card} dropped`));
  const [item] = new BacklogStore(home).items();
  assert.equal(item.id, helper.card);
  assert.equal(item.state, 'dropped');
  // an unknown id is still refused
  assert.notEqual((await backlog(home, 'drop', 'ic_nosuchcard12')).code, 0);
});

test('an implicit card with no branch is adopted as one open card: one add, no start and no claim, so it stays in the Backlog', async () => {
  const home = tmp('implicit-adopt-nobranch');
  const helper = await start(home, 'a-scout', '--kind', 'helper', '--task', 'look at the thing');
  assert.equal((await backlog(home, 'adopt', helper.card, '--title', 'Look at the thing')).code, 0);
  const events = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8').trim().split('\n');
  assert.deepEqual(
    events.map((line) => JSON.parse(line).op),
    ['add', 'link', 'edit'],
    'the stored add, the link that lists it and the title typed: no start, and no claim (a claim with no branch would sit in Working with nobody on it)',
  );
  const [item] = new BacklogStore(home).items();
  assert.equal(item.title, 'Look at the thing');
  assert.equal(item.state, 'open');
});

const cardsOf = async (home: string): Promise<BoardCard[]> => {
  const sessions = tmp('implicit-live');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  const data = await new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
  }).snapshot();
  return data.lanes.flatMap((lane) => lane.cards);
};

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
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
  });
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

const names = (cards: BoardCard[]) => cards.flatMap((card) => card.agents.map((one) => one.name));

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

/** `agent start` raw: the whole answer, so a test can read the `joined` line. */
const startOut = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  return done.stdout.trim().split('\n');
};
const AUTHOR = ['--role', 'author', '--repo', 'acme/widgets'];

test('a --kind reviewer start that joins the branch’s card does not suggest --new-card, which that start refuses', async () => {
  const home = tmp('join-reviewer');
  const first = await start(home, 'ou-one', ...AUTHOR, '--branch', 'feat-rv', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-one', '--commit', 'abc1234')).code, 0);
  const [line, joined] = await startOut(
    home,
    'rv-one',
    '--kind',
    'reviewer',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-rv',
    '--task',
    'review',
  );
  assert.equal(line.split(' ')[2], first.card);
  assert.match(
    joined,
    new RegExp(`^joined ${first.card} \\(build\\): the open card on feat-rv\\.$`),
  );
});

test('a cardless start on a branch whose card is still open joins it, says so, and puts the card in Working', async () => {
  const home = tmp('join-open');
  const first = await start(home, 'ou-one', ...AUTHOR, '--branch', 'feat-join', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-one', '--commit', 'abc1234')).code, 0);
  // finished, not landed or dropped: the branch's card is still open (a built branch under review)
  const [line, joined] = await startOut(
    home,
    'ou-two',
    ...AUTHOR,
    '--branch',
    'feat-join',
    '--task',
    'rework',
  );
  assert.equal(line.split(' ')[2], first.card);
  assert.match(
    joined,
    new RegExp(`^joined ${first.card} \\(build\\): the open card on feat-join\\.`),
  );
  assert.deepEqual(cardOf(home, 'ou-two'), [first.card]);
  assert.equal(rowsOf(home).filter((row) => row.op === 'add').length, 1, 'no second card');
  const card = (await cardsOf(home)).find((one) => one.agents.some((one) => one.name === 'ou-two'));
  assert.equal(card?.column, 'working');
  assert.deepEqual(card?.agents.map((one) => one.name).sort(), ['ou-one', 'ou-two']);
  // the open author on the card stops a third, and the stop names the card and the way out
  const third = await agent(
    home,
    'start',
    'ou-three',
    ...AUTHOR,
    '--branch',
    'feat-join',
    '--task',
    'again',
  );
  assert.notEqual(third.code, 0);
  assert.match(third.stderr, /already has an open author run/);
  assert.match(third.stderr, new RegExp(`${first.card}.*--new-card`));
});

test('--new-card, a landed or dropped card, a branchless helper and a typed --card do not join', async () => {
  const home = tmp('join-not');
  const first = await start(home, 'ou-one', ...AUTHOR, '--branch', 'feat-n', '--task', 'build');
  assert.equal((await agent(home, 'finish', 'ou-one')).code, 0);
  const fresh = await start(
    home,
    'ou-fresh',
    ...AUTHOR,
    '--branch',
    'feat-n',
    '--new-card',
    '--task',
    'b',
  );
  assert.notEqual(fresh.card, first.card);
  assert.equal((await agent(home, 'finish', 'ou-fresh')).code, 0);
  // the oldest card with no story or listing: the first is still the join target for a later start
  const store = new BacklogStore(home);
  store.done(first.card);
  store.drop(fresh.card);
  const later = await start(home, 'ou-later', ...AUTHOR, '--branch', 'feat-n', '--task', 'reuse');
  assert.notEqual(
    later.card,
    first.card,
    'a landed card ends the work: the reused name is its own',
  );
  assert.notEqual(later.card, fresh.card, 'and so does a dropped one');
  assert.equal((await agent(home, 'finish', 'ou-later')).code, 0);
  // a helper with no branch makes its own, and helper or research with a branch is put on the open card
  const scout = await start(home, 'a-scout', '--kind', 'helper', '--task', 'look');
  assert.notEqual(scout.card, later.card);
  const [, note] = await startOut(
    home,
    'a-lookup',
    '--kind',
    'research',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-n',
    '--task',
    'look at it',
  );
  assert.match(note, new RegExp(`^joined ${later.card}`));
  // a typed card is unchanged
  const typed = await start(
    home,
    'ou-typed',
    '--role',
    'author',
    '--card',
    later.card,
    '--task',
    't',
  );
  assert.equal(typed.card, undefined, 'a start that named its card prints nothing extra');
  assert.deepEqual(cardOf(home, 'ou-typed'), [later.card]);
});

test('a joining author joins a listed card and writes no claim; main and a storyteller by branch never join', async () => {
  const home = tmp('join-listed');
  const item = new BacklogStore(home).add({
    title: 'Listed work',
    repo: 'acme/widgets',
    branch: 'feat-l',
  });
  const [line, joined] = await startOut(
    home,
    'ou-l',
    ...AUTHOR,
    '--branch',
    'feat-l',
    '--task',
    'go',
  );
  assert.equal(line.split(' ')[2], item.id);
  assert.match(joined, new RegExp(`^joined ${item.id} \\(Listed work\\)`));
  assert.equal(readFileSync(new BacklogStore(home).file, 'utf8').includes('"op":"claim"'), false);
  // main names no work, so a helper on it makes its own card
  const onMain = await start(
    home,
    'a-main',
    '--kind',
    'helper',
    '--repo',
    'acme/widgets',
    '--branch',
    'main',
    '--task',
    'x',
  );
  assert.match(onMain.card, IMPLICIT);
  // a storyteller reading a branch has no card of its own and joins nothing
  const before = new BacklogStore(home).items().length;
  const teller = await start(
    home,
    'tell-l',
    '--role',
    'storyteller',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-l',
    '--task',
    's',
  );
  assert.equal(teller.card, undefined);
  assert.equal(new BacklogStore(home).items().length, before);
});

test('a joined start with --lane warns as a minting start does, and a joined start the registry refuses leaves no claim or link', async () => {
  const home = tmp('join-lane-refused');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Listed work', repo: 'acme/widgets', branch: 'feat-lane' });
  // a typed lane is ignored with the same warning, not refused as a lane beside a card
  const minting = await agent(
    home,
    'start',
    'a-lane-mint',
    '--kind',
    'helper',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-other',
    '--lane',
    'x',
    '--task',
    't',
  );
  assert.equal(minting.code, 0, minting.stderr);
  const joining = await agent(
    home,
    'start',
    'a-lane-join',
    '--kind',
    'helper',
    '--repo',
    'acme/widgets',
    '--branch',
    'feat-lane',
    '--lane',
    'x',
    '--task',
    't',
  );
  assert.equal(joining.code, 0, joining.stderr);
  assert.match(joining.stdout, new RegExp(`joined ${item.id}`));
  const warning = /--lane is ignored: a run’s lane is its repo’s/;
  assert.match(minting.stderr, warning);
  assert.match(joining.stderr, warning);
  // a refused start (an effort too long) writes nothing to the card: no claim, no link
  const other = store.add({ title: 'More work', repo: 'acme/widgets', branch: 'feat-refused' });
  const before = rowsOf(home).length;
  const refused = await agent(
    home,
    'start',
    'ou-refused',
    ...AUTHOR,
    '--branch',
    'feat-refused',
    '--effort',
    'x'.repeat(40),
    '--task',
    'go',
    '--session',
    '11111111-2222-3333-4444-555555555555',
  );
  assert.notEqual(refused.code, 0);
  assert.equal(rowsOf(home).length, before, 'no row on the card: no claim, no link');
  const kept = new BacklogStore(home).items().find((one) => one.id === other.id);
  assert.equal(kept?.session ?? null, null);
});

test('a minting author start whose stored card another start already joined is refused as a second author', async () => {
  const home = tmp('join-race');
  // start B joined the card start A stored and got in first; A then starts on its minted id
  const first = await start(home, 'ou-b', ...AUTHOR, '--branch', 'feat-race', '--task', 'b');
  const registry = new AgentRegistry(home, undefined, cardLookup(new BacklogStore(home)));
  assert.throws(
    () =>
      registry.start({
        name: 'ou-a',
        sid: SID,
        kind: 'author',
        task: 'a',
        repo: 'acme/widgets',
        branch: 'feat-race',
        mintedCard: first.card,
      }),
    /already has an open author run/,
  );
});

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
