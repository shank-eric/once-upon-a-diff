/**
 * One piece of work, one card (bl_mwe3xfg6b0c05a). Work and its card are joined when the card is written (`backlog add --branch`
 * adopts an implicit card with a run open on that branch), and `backlog drop` of a card with an open run is refused unless `--into` moves the runs to another card.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { runCli, tmp } from './helpers.ts';
import {
  REPO,
  add,
  adhoc,
  agent,
  backlog,
  cardsOf,
  env,
  idleBoards,
  mine,
  names,
  rows,
} from './duplicate-cards-helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';

// a snapshot starts git looks in the background: wait them out so no child process or timer outlives the file (the leak guard)
after(idleBoards);

test('work first, then card: backlog add on the branch adopts the open implicit card with its title and note, and says so', async () => {
  const home = tmp('dup-work-first');
  const implicitId = await adhoc(home, 'dup-a');
  assert.ok(implicitId.startsWith('bl_'));
  const done = await backlog(
    home,
    'add',
    'Fix the widget',
    '--note',
    'The note',
    '--repo',
    REPO,
    '--branch',
    'dup-a',
  );
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, new RegExp(`${implicitId}.*joined`));
  const adds = rows(home)
    .map((row) => JSON.parse(row))
    .filter((row) => row.op === 'add');
  assert.equal(adds.length, 1, 'one card in backlog.jsonl');
  assert.equal(adds[0].id, implicitId, 'under the implicit id, as adopt writes it');
  // (the card was stored by the start, ADR-29: the add is that one, and the typed title and note are an edit after the link that lists it)
  const [listed] = new BacklogStore(home).listed();
  assert.equal(listed.id, implicitId);
  assert.equal(listed.title, 'Fix the widget');
  assert.equal(listed.note, 'The note');
  const found = mine(await cardsOf(home), implicitId);
  assert.equal(found.length, 1, 'one card on the board');
  assert.equal((await cardsOf(home)).filter((card) => card.kind === 'agent').length, 0);
  assert.equal(found[0].title, 'Fix the widget');
  assert.deepEqual(names(found[0]), ['ou-dup', 'review-dup']);
});

test('a card that matches no open implicit card is a plain add: another branch, another repo, or work that is over', async () => {
  const home = tmp('dup-plain-add');
  await adhoc(home, 'dup-a');
  const other = await add(home, 'Other branch', 'dup-other');
  const elsewhere = await add(home, 'Other repo', 'dup-a', 'acme/gadgets');
  assert.ok(other.startsWith('bl_') && elsewhere.startsWith('bl_'));
  assert.equal((await agent(home, 'finish', 'review-dup', '--findings', '0')).code, 0);
  const reused = await add(home, 'Added after the work', 'dup-a');
  assert.ok(
    reused.startsWith('bl_'),
    'a branch name reused after the work finished is its own card',
  );
  const cards = await cardsOf(home);
  for (const id of [other, elsewhere, reused]) {
    const found = mine(cards, id);
    assert.equal(found.length, 1, id);
    assert.equal(found[0].kind, 'backlog', `${id} is its own card in Backlog`);
  }
  assert.equal(
    cards.filter((card) => card.kind === 'agent').length,
    1,
    'the work is still its card',
  );
});

test('a card added on a default branch is a plain add, even with an author open on that branch', async () => {
  const home = tmp('dup-defaults');
  const main = await adhoc(home, 'main');
  assert.ok(main.startsWith('bl_'));
  const added = await add(home, 'On main', 'main');
  assert.ok(added.startsWith('bl_'), 'no adopting of the implicit card on main');
  assert.equal(mine(await cardsOf(home), added).length, 1);
  assert.ok(
    !new BacklogStore(home).listed().some((one) => one.id === main),
    'the implicit card was not adopted',
  );
});

test('doctor names each existing duplicate pair and the drop --into that merges it; it merges nothing', async () => {
  const home = tmp('dup-doctor');
  const implicitId = await adhoc(home, 'dup-a');
  // the duplicate as it was made before a join happened at write time: a bl_ card written by hand
  const store = new BacklogStore(home);
  const twin = store.add({ title: 'The twin', repo: REPO, branch: 'dup-a' });
  const lone = store.add({ title: 'On another branch', repo: REPO, branch: 'dup-other' });
  const before = rows(home).length;
  const done = await runCli(home, ['doctor'], env);
  const text = `${done.stdout}${done.stderr}`;
  assert.match(text, new RegExp(`${twin.id}.*${implicitId}`));
  assert.match(text, new RegExp(`backlog drop ${twin.id} --into ${implicitId}`));
  assert.doesNotMatch(text, new RegExp(`drop ${lone.id}`));
  assert.equal(rows(home).length, before, 'doctor merged nothing');
});
