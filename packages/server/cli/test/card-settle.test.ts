/*
 * `once-upon card settle`: a dry run lists each card with its rule and writes nothing, --write needs rules named, --undo puts back what
 * the journal says was dropped. The rules and the sweep are tested in state and core; this is the verb's arguments and output (runVerb, no spawn).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runVerb, tmp } from './helpers.ts';
import { RUN_ARCHIVE_DAYS } from '@once-upon-a-diff/terms/retention';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';

const cardOf = (store: BacklogStore, id: string) => store.items().find((one) => one.id === id)!;

const ago = (days: number) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

function homeWithCards() {
  const home = tmp('card-settle');
  const store = new BacklogStore(home);
  const never = store.add({
    title: 'never ran',
    source: 'agent',
    repo: 'acme/widgets',
    at: ago(10),
  });
  const listed = store.add({ title: 'listed', repo: 'acme/widgets', at: ago(10) });
  return { home, store, never, listed };
}

test('a dry run lists the card with its rule, counts per rule, and writes nothing', async () => {
  const { home, store, never, listed } = homeWithCards();
  const before = readFileSync(store.file, 'utf8');
  const result = await runVerb(home, ['card', 'settle']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /would close 1 of 1 automatic open cards/);
  assert.match(result.stdout, /C2 it never ran: 1/);
  assert.ok(result.stdout.includes(`C2  ${never.id}  agent`));
  assert.ok(!result.stdout.includes(listed.id));
  assert.ok(!result.stdout.includes('never ran  '), 'the title is not printed');
  assert.match(result.stdout, /a dry run: nothing was written/);
  assert.match(result.stdout, /0 cards marked done by C4 \(a merged PR\) are not undone by --undo/);
  assert.match(result.stdout, new RegExp(`${RUN_ARCHIVE_DAYS} days after it closed`));
  assert.ok(!result.stdout.includes('30 days'));
  assert.equal(readFileSync(store.file, 'utf8'), before);
});

test('--write names its rules, --undo puts the card back, a bad rule is refused', async () => {
  const { home, store, never } = homeWithCards();
  const noRule = await runVerb(home, ['card', 'settle', '--write']);
  assert.notEqual(noRule.code, 0);
  assert.match(noRule.stderr, /--write needs --rule/);
  const bad = await runVerb(home, ['card', 'settle', '--rule', 'C9']);
  assert.match(bad.stderr, /--rule takes/);
  const both = await runVerb(home, ['card', 'settle', '--write', '--undo']);
  assert.notEqual(both.code, 0);

  const wrote = await runVerb(home, ['card', 'settle', '--write', '--rule', 'c2']);
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.match(wrote.stdout, /closed 1 card, skipped 0/);
  assert.match(wrote.stdout, /0 cards marked done by C4/);
  assert.equal(cardOf(store, never.id).state, 'dropped');
  const again = await runVerb(home, ['card', 'settle', '--write', '--rule', 'C2']);
  assert.match(again.stdout, /closed 0 cards/);

  const undone = await runVerb(home, ['card', 'settle', '--undo']);
  assert.match(undone.stdout, /put back 1 card/);
  assert.equal(cardOf(store, never.id).state, 'open');
});
