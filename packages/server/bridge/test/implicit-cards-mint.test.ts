/** Implicit cards (ADR-27), a start mints a card, restarts and critics name it. Shared setup is in implicit-cards-helpers.ts. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers.ts';
import { idleBoards } from './board-stub.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { IMPLICIT, agent, backlog, cardOf, rowsOf, start } from './implicit-cards-helpers.ts';

after(idleBoards);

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
  assert.match(open.stderr, new RegExp(`no branch on ${card.id}`));
  assert.match(open.stderr, /backlog branch/);
  assert.match(open.stderr, /--pr N/);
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
