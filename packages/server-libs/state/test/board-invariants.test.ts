/* The board invariants (src/queues/backlog/board-invariants.ts): each predicate on a hand-built board, passing and failing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import {
  cardsOnceProblems,
  columnAgreementProblems,
  heldProblems,
  invariantRunsOf,
  runsShowProblems,
  type InvariantCard,
} from '../src/queues/backlog/board-invariants.ts';

const item = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  source: 'backlog' as const,
  state: 'open' as const,
  landed_at: null,
  hold: false,
  attached: null,
  ...more,
});
const ATTACH = { repo: 'acme/widgets', branch: 'feat/x', at: '2026-11-02T09:00:00Z' };
const own = (id: string, column: string): InvariantCard => ({
  id: `backlog:${id}`,
  kind: 'backlog',
  column,
  backlog: { id },
});
const work = (column: string, more: Partial<InvariantCard> = {}): InvariantCard => ({
  id: 'branch:acme/widgets@feat/x',
  kind: 'work',
  repo: 'acme/widgets',
  branch: 'feat/x',
  column,
  ...more,
});

test('(a) a card on one board card passes; twice, missing and shown loose beside its work fail', () => {
  const items = [item('bl_a')];
  assert.deepEqual(cardsOnceProblems({ cards: [own('bl_a', 'backlog')], items }), []);
  const twice = [own('bl_a', 'backlog'), work('ready', { from_backlog: [{ id: 'bl_a' }] })];
  assert.equal(cardsOnceProblems({ cards: twice, items }).length, 1);
  assert.equal(cardsOnceProblems({ cards: [], items }).length, 1);
  assert.deepEqual(cardsOnceProblems({ cards: [], items, offBoard: new Set(['bl_a']) }), []);
  const attached = [item('bl_a', { attached: ATTACH })];
  const loose = [own('bl_a', 'hold'), work('ready')];
  assert.equal(cardsOnceProblems({ cards: loose, items: attached }).length, 1);
  const carried = [work('hold', { from_backlog: [{ id: 'bl_a' }] })];
  assert.deepEqual(cardsOnceProblems({ cards: carried, items: attached }), []);
  // a card with no attach is its own card, however many cards sit on its branch
  assert.deepEqual(cardsOnceProblems({ cards: loose, items: [item('bl_a')] }), []);
});

test('(a) a closed or unlisted card is not asked to show', () => {
  const items = [
    item('bl_a', { landed_at: '2026-11-01T00:00:00Z' }),
    item('ic_b', { source: 'agent' }),
  ];
  assert.deepEqual(cardsOnceProblems({ cards: [], items }), []);
});

test('(b) a held card is in On hold unless a run on it keeps its column', () => {
  const items = [item('bl_a', { hold: true, attached: ATTACH })];
  const held = [work('hold', { from_backlog: [{ id: 'bl_a' }] })];
  assert.deepEqual(heldProblems({ cards: held, items, runs: [] }), []);
  const ready = [work('ready', { from_backlog: [{ id: 'bl_a' }] })];
  assert.equal(heldProblems({ cards: ready, items, runs: [] }).length, 1);
  const running = [
    work('working', {
      from_backlog: [{ id: 'bl_a' }],
      agents: [{ key: 'abcd:build', state: 'running' }],
    }),
  ];
  const runs = [{ card: 'bl_a', key: 'abcd:build', open: true }];
  assert.deepEqual(heldProblems({ cards: running, items, runs }), []);
  // a run parked on a story review does not keep it
  const parked = [
    work('ready', {
      from_backlog: [{ id: 'bl_a' }],
      agents: [{ key: 'abcd:build', state: 'review', review: true }],
    }),
  ];
  assert.equal(heldProblems({ cards: parked, items, runs }).length, 1);
  // the work card the attach names is held too, even when it carries nothing
  assert.equal(
    heldProblems({ cards: [own('bl_a', 'hold'), work('ready')], items, runs: [] }).length,
    1,
  );
});

test('(c) the board column is the record’s, or a pair the caller allows', () => {
  const cards = [own('bl_a', 'ready')];
  const expected = new Map([['bl_a', 'checks']]);
  assert.equal(columnAgreementProblems({ cards, expected }).length, 1);
  assert.deepEqual(
    columnAgreementProblems({
      cards,
      expected,
      allowed: (board, said) => board === 'ready' && said === 'checks',
    }),
    [],
  );
  assert.deepEqual(columnAgreementProblems({ cards, expected: new Map([['bl_a', 'ready']]) }), []);
});

test('(d) an open run that names a shown card appears on a card carrying it', () => {
  const items = [item('bl_a')];
  const runs = [{ card: 'bl_a', key: 'abcd:build', open: true }];
  const shown = [{ ...own('bl_a', 'working'), agents: [{ key: 'abcd:build', state: 'running' }] }];
  assert.deepEqual(runsShowProblems({ cards: shown, items, runs }), []);
  assert.equal(runsShowProblems({ cards: [own('bl_a', 'working')], items, runs }).length, 1);
  assert.deepEqual(
    runsShowProblems({
      cards: [own('bl_a', 'working')],
      items,
      runs: [{ ...runs[0]!, open: false }],
    }),
    [],
  );
});

test('an open run that a later run on its card left behind is not asked to show', () => {
  const run = (name: string, minute: number, state: string) =>
    ({
      sid: 'abcd1234',
      name,
      card: 'bl_a',
      state,
      started: new Date(Date.UTC(2026, 10, 2, 9, minute)),
      ended: null,
    }) as never as Parameters<typeof invariantRunsOf>[0][0];
  const runs = invariantRunsOf([run('old', 0, 'waiting'), run('new', 5, 'running')]);
  assert.deepEqual(
    runs.map((one) => [one.key, one.open]),
    [
      ['abcd1234:old', false],
      ['abcd1234:new', true],
    ],
  );
});

test('(a) a card holding a PR is not asked to carry a later PR from its reused branch; one with no PR still is', () => {
  const next = work('ready', { id: 'pr:acme/widgets#7267' });
  const items = [item('bl_a', { attached: ATTACH, pr: 7266 })];
  assert.deepEqual(cardsOnceProblems({ cards: [own('bl_a', 'backlog'), next], items }), []);
  const loose = [own('bl_c', 'hold'), work('ready')];
  const noPr = [item('bl_c', { attached: ATTACH, pr: null })];
  assert.equal(cardsOnceProblems({ cards: loose, items: noPr }).length, 1);
});
