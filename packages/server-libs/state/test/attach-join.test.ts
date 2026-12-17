/*
 * The recorded link of a card to its work (ADR-25): an `attach` row, or the `start` that named a branch, is the one join. The fold keeps it
 * (latest wins, a someday mark keeps it, a reopen clears it) and `cardRiddenOn` finds the work card from it and from nothing else.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import * as backlog from '../src/queues/backlog/index.ts';
import { cardRiddenOn, foldBacklog } from '../src/queues/backlog/index.ts';
import { attachedTo, isAttached, joinsWork } from '../src/queues/backlog/cards/state.ts';

const REPO = 'acme/widgets';
const stamp = (hour: number) => `2026-11-02T${String(hour).padStart(2, '0')}:00:00.000Z`;
type Row = Record<string, unknown>;
const add = (more: Row = {}): Row => ({
  op: 'add',
  id: 'bl_card000001',
  title: 'A card',
  note: null,
  repo: REPO,
  branch: 'feat/x',
  by: 'cli',
  at: stamp(8),
  ...more,
});
const row = (kind: string, hour: number, more: Row = {}): Row => ({
  op: kind,
  id: 'bl_card000001',
  by: 'cli',
  at: stamp(hour),
  ...more,
});
const fold = (rows: Row[]) => foldBacklog(rows.map((one) => JSON.stringify(one)).join('\n'))[0]!;
const attach = (hour: number, branch = 'feat/x') => row('attach', hour, { repo: REPO, branch });
const workCard = (branch: string) =>
  ({ kind: 'work', repo: REPO, branch, agents: [] }) as never as Parameters<
    typeof cardRiddenOn
  >[1][0];

test('an attach row links the card; an open card with a branch and no row is not linked', () => {
  assert.equal(isAttached(fold([add()])), false);
  const item = fold([add(), attach(9)]);
  assert.equal(isAttached(item), true);
  assert.deepEqual(attachedTo(item), { repo: REPO, branch: 'feat/x', at: stamp(9) });
  // the fold changed nothing else: the card is still open and was never started
  assert.equal(item.state, 'open');
  assert.equal(item.started_at, null);
});

test('a held card is attached by its record, and the hold does not end it', () => {
  const item = fold([add(), attach(9), row('hold', 10, { on: true })]);
  assert.equal(item.hold, true);
  assert.equal(isAttached(item), true);
  const work = workCard('feat/x');
  assert.equal(cardRiddenOn(item, [work]), work);
});

test('a card set aside for someday keeps its attach', () => {
  const item = fold([add(), attach(9), row('someday', 10, { on: true })]);
  assert.equal(item.someday, true);
  assert.equal(isAttached(item), true);
});

test('a reopen clears the attach, and the next attach links it again', () => {
  const dropped = [add(), attach(9), row('drop', 10)];
  assert.equal(isAttached(fold(dropped)), true);
  const reopened = fold([...dropped, row('reopen', 11)]);
  assert.equal(isAttached(reopened), false);
  assert.equal(isAttached(fold([...dropped, row('reopen', 11), attach(12)])), true);
});

test('a start row derives the attach for a card that has none: an old started card stays linked', () => {
  const item = fold([add({ branch: null }), row('start', 9, { branch: 'feat/y', repo: REPO })]);
  assert.deepEqual(attachedTo(item), { repo: REPO, branch: 'feat/y', at: stamp(9) });
  assert.equal(cardRiddenOn(item, [workCard('feat/y'), workCard('feat/x')])?.branch, 'feat/y');
});

test('the latest attach wins, so a moved branch moves the link', () => {
  const item = fold([add(), attach(9, 'feat/x'), attach(10, 'feat/moved')]);
  assert.equal(attachedTo(item)?.branch, 'feat/moved');
  const [first, moved] = [workCard('feat/x'), workCard('feat/moved')];
  assert.equal(cardRiddenOn(item, [first, moved]), moved);
});

test('no attach, no card: a card on the card’s own branch is not its work', () => {
  const item = fold([add()]);
  assert.equal(cardRiddenOn(item, [workCard('feat/x')]), undefined);
});

test('a card with a PR rides on its PR card only, never on whatever else is on its branch', () => {
  const item = { ...fold([add(), attach(9)]), pr: 7 };
  const byNumber = { ...workCard('feat/renamed'), pr: { number: 7 } } as never as ReturnType<
    typeof workCard
  >;
  const byBranch = workCard('feat/x');
  assert.equal(cardRiddenOn(item, [byBranch, byNumber]), byNumber);
  assert.equal(
    cardRiddenOn(item, [byBranch]),
    undefined,
    'its PR closed: the branch is another PR now',
  );
  assert.equal(
    cardRiddenOn({ ...item, pr: null }, [byBranch]),
    byBranch,
    'no PR: the attach branch',
  );
});

test('a someday card keeps its attach but does not join work while it is someday; a hold does not stop it', () => {
  const someday = fold([add(), attach(9), row('someday', 10, { on: true })]);
  assert.equal(isAttached(someday), true);
  assert.equal(joinsWork(someday), false);
  const held = fold([add(), attach(9), row('hold', 10, { on: true, reason: 'wait' })]);
  assert.equal(joinsWork(held), true);
});

test('an attach on a dropped card is ignored', () => {
  const item = fold([add(), row('drop', 9), attach(10)]);
  assert.equal(isAttached(item), false);
});

test('the backlog module has no read-time repo and branch match: a card is ridden on only through its recorded attach', () => {
  assert.equal('cardOnBranch' in backlog, false);
});
