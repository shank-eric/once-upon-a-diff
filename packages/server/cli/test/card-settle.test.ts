/*
 * `once-upon card settle`: a dry run lists each card with its rule and writes nothing, --write needs rules named, --undo puts back what
 * the journal says was dropped. The rules and the sweep are tested in state and core; this is the verb's arguments and output (runVerb, no spawn).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp } from './helpers.ts';
import { RUN_ARCHIVE_DAYS } from '@once-upon-a-diff/terms/retention';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { seenCheckout } from '@once-upon-a-diff/foundation/checkouts';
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

function homeWithStoredPaths() {
  const { home, store, never } = homeWithCards();
  const fixture = worktreeFixture();
  seenCheckout(home, 'acme/widgets', fixture.main);
  const gone = path.join(fixture.trees, 'gone');
  const stored = store.add({ title: 'stored', source: 'pr', repo: 'acme/widgets', at: ago(10) });
  store.link(stored.id, { worktree: gone });
  return { home, store, never, stored, gone };
}

test('the worktree rule: a dry run lists the path to clear and writes nothing; --write --rule worktree clears it', async () => {
  const { home, store, stored, gone } = homeWithStoredPaths();
  const before = readFileSync(store.file, 'utf8');
  const dry = await runVerb(home, ['card', 'settle']);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /would clear 1 stored worktree path; 1 open card stores one/);
  assert.match(dry.stdout, /^kept: none$/m);
  assert.ok(dry.stdout.includes(`worktree  ${stored.id}  pr  `));
  assert.ok(dry.stdout.includes(gone));
  assert.equal(readFileSync(store.file, 'utf8'), before);

  const only = await runVerb(home, ['card', 'settle', '--rule', 'worktree']);
  assert.ok(!only.stdout.includes('automatic open cards'), 'no card rule ran');
  assert.ok(only.stdout.includes(stored.id));
  assert.equal(readFileSync(store.file, 'utf8'), before);

  const wrote = await runVerb(home, ['card', 'settle', '--write', '--rule', 'Worktree']);
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.match(wrote.stdout, /cleared 1 worktree path, skipped 0/);
  assert.ok(!wrote.stdout.includes('closed '), 'no card was closed');
  assert.equal(cardOf(store, stored.id).worktree, null);
  assert.equal(cardOf(store, stored.id).state, 'open');
});

test('--write with another rule, or none, never clears a worktree path; --undo does not take the rule', async () => {
  const { home, store, stored, gone } = homeWithStoredPaths();
  const other = await runVerb(home, ['card', 'settle', '--write', '--rule', 'C2']);
  assert.equal(other.code, 0, other.stderr);
  assert.ok(!other.stdout.includes('worktree path'));
  assert.equal(cardOf(store, stored.id).worktree, gone);
  const none = await runVerb(home, ['card', 'settle', '--write']);
  assert.match(none.stderr, /--write needs --rule/);
  assert.equal(cardOf(store, stored.id).worktree, gone);
  const undo = await runVerb(home, ['card', 'settle', '--undo', '--rule', 'worktree']);
  assert.notEqual(undo.code, 0);
  assert.match(undo.stderr, /worktree/);
});

test('--write --rule C2,worktree: a card C2 closes is skipped by the worktree rule, not counted as cleared', async () => {
  const { home, store, gone } = homeWithStoredPaths();
  const never = store.add({ title: 'never', source: 'agent', repo: 'acme/widgets', at: ago(10) });
  store.link(never.id, { worktree: gone });
  const wrote = await runVerb(home, ['card', 'settle', '--write', '--rule', 'C2,worktree']);
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.match(wrote.stdout, /closed 2 cards, skipped 0/);
  assert.match(wrote.stdout, /cleared 1 worktree path, skipped 1/);
  assert.equal(cardOf(store, never.id).state, 'dropped');
  assert.equal(cardOf(store, never.id).worktree, gone);
});
