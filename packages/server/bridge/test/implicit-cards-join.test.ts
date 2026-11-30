/** Implicit cards (ADR-27), a cardless start joins its branch's open card. Shared setup is in implicit-cards-helpers.ts. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmp } from './helpers.ts';
import { idleBoards } from './board-stub.ts';
import { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import {
  AUTHOR,
  IMPLICIT,
  SID,
  agent,
  cardOf,
  cardsOf,
  rowsOf,
  start,
  startOut,
} from './implicit-cards-helpers.ts';

after(idleBoards);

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
