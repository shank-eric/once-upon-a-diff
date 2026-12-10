/** Implicit cards (ADR-27), listing, adopting and dropping an implicit card. Shared setup is in implicit-cards-helpers.ts. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers.ts';
import { idleBoards } from './board-stub.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { agent, backlog, rowsOf, start } from './implicit-cards-helpers.ts';

after(idleBoards);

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
  // an id verb finds the card without an adopt step (ADR-29)
  const hold = await backlog(home, 'hold', live.card);
  assert.equal(hold.code, 0, hold.stderr);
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
    [
      ['add', 'agent'],
      ['attach', undefined],
    ],
    'the start stored the card, hidden from the lists, and recorded its link to the branch',
  );
  const adopted = await backlog(home, 'adopt', author.card);
  assert.equal(adopted.code, 0, adopted.stderr);
  const events = readFileSync(path.join(home, 'backlog.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((event) => event.op),
    ['add', 'attach', 'link', 'start'],
    'the stored add (no second one), the attach the first start recorded, the link that lists it, and the start a card with a branch gets',
  );
  assert.equal(events[0].id, author.card);
  assert.equal(events[0].title, 'build the thing with more detail');
  assert.equal(events[0].repo, 'acme/widgets');
  assert.equal(events[0].branch, 'adhoc-x');
  assert.equal(events[1].branch, 'adhoc-x');
  assert.equal(events[2].source, 'backlog');
  assert.equal(events[3].branch, 'adhoc-x');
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
