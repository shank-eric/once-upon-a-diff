/*
 * The five rules that close an automatic card (state/src/queues/backlog/settle.ts) and the guards before them: each rule has its closing case and
 * its refusals, a guard keeps a card whatever a rule says, and a card is closed by the first rule that fits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { foldBacklog } from '../src/queues/backlog/index.ts';
import {
  SETTLE_COOL_OFF_MS,
  settleFor,
  type SettleFacts,
  type SettleOutcome,
  type SettleRule,
} from '../src/queues/backlog/settle.ts';
import type { LedgerAgent } from '../src/records/agents/ledger.ts';
import type { BacklogItem } from '../src/queues/backlog/types.ts';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 24 * 3600 * 1000;
const iso = (ago: number) => new Date(NOW - ago).toISOString();
type Row = Record<string, unknown>;

const card = (more: Row = {}, rows: Row[] = []): BacklogItem =>
  foldBacklog(
    [
      {
        op: 'add',
        id: 'bl_card000001',
        title: 'A card',
        source: 'agent',
        repo: 'acme/widgets',
        by: 'cli',
        at: iso(10 * DAY),
        ...more,
      },
      ...rows.map((one) => ({ id: 'bl_card000001', by: 'cli', at: iso(9 * DAY), ...one })),
    ]
      .map((one) => JSON.stringify(one))
      .join('\n'),
  )[0]!;

const run = (more: Partial<LedgerAgent> = {}): LedgerAgent =>
  ({
    sid: 'abcd1234',
    name: 'helper-1',
    state: 'done',
    kind: 'helper',
    started: new Date(NOW - 5 * DAY),
    ended: new Date(NOW - 5 * DAY + 60_000),
    ...more,
  }) as LedgerAgent;

const facts = (more: Partial<SettleFacts> = {}): SettleFacts => ({
  nowMs: NOW,
  coolOffMs: SETTLE_COOL_OFF_MS,
  runs: [run()],
  liveSession: false,
  pr: () => null,
  twin: () => null,
  branch: () => ({ state: 'live', why: 'its branch is live and not merged' }),
  worktree: () => null,
  storyBlocks: () => false,
  ...more,
});

const closes = (outcome: SettleOutcome): SettleRule | null =>
  outcome.kind === 'close' ? outcome.rule : null;

test('C1 closes a card that is only the record of finished helper and research runs', () => {
  const outcome = settleFor(card(), facts({ runs: [run(), run({ kind: 'research' })] }));
  assert.equal(closes(outcome), 'C1');
  assert.equal((outcome as { factAt: string }).factAt, iso(5 * DAY - 60_000));
});

test('C1 never closes a card with an author run, a recorded attach, a failed run, an open run or a listed source', () => {
  const author = settleFor(card(), facts({ runs: [run(), run({ kind: 'author' })] }));
  assert.equal(author.kind, 'offer');
  const attached = card({}, [{ op: 'attach', repo: 'acme/widgets', branch: 'master' }]);
  assert.equal(settleFor(attached, facts()).kind, 'offer');
  const failed = settleFor(card(), facts({ runs: [run({ state: 'failed' })] }));
  assert.deepEqual(failed, { kind: 'offer', why: 'a failed run is not acknowledged' });
  const acked = settleFor(
    card(),
    facts({ runs: [run({ state: 'failed', acked: new Date(NOW) })] }),
  );
  assert.equal(acked.kind, 'offer');
  assert.equal(
    settleFor(card(), facts({ runs: [run({ state: 'running', ended: null })] })).kind,
    'keep',
  );
  assert.deepEqual(settleFor(card({ source: 'backlog' }), facts()), {
    kind: 'keep',
    why: 'a listed card',
  });
});

test('C1 and C2 leave a card that holds a feature branch, a PR or a story; a default branch does not count', () => {
  for (const more of [{ branch: 'feat/x' }, { pr: 4 }, { story: 'acme-widgets-4' }]) {
    assert.equal(closes(settleFor(card(more), facts({ runs: [] }))), null, JSON.stringify(more));
  }
  assert.equal(closes(settleFor(card({ branch: 'master' }), facts())), 'C1');
});

test('C2 closes an agent card no run names', () => {
  assert.equal(closes(settleFor(card(), facts({ runs: [] }))), 'C2');
  assert.equal(closes(settleFor(card({ source: 'session' }), facts({ runs: [] }))), null);
});

test('C4 done at the merge time when GitHub says the PR merged, a drop when it closed, nothing while it is open', () => {
  const item = card({ pr: 9, branch: 'feat/x' });
  const merged = settleFor(
    item,
    facts({ pr: () => ({ state: 'merged', at: '2026-12-08T00:00:00.000Z' }) }),
  );
  assert.deepEqual(
    [merged.kind, (merged as { action: string }).action, (merged as { factAt: string }).factAt],
    ['close', 'done', '2026-12-08T00:00:00.000Z'],
  );
  const closed = settleFor(
    item,
    facts({ pr: () => ({ state: 'closed', at: '2026-12-08T00:00:00.000Z' }) }),
  );
  assert.equal((closed as { action: string }).action, 'drop');
  assert.equal(settleFor(item, facts({ pr: () => ({ state: 'open' }) })).kind, 'offer');
  assert.equal(settleFor(item, facts()).kind, 'offer');
});

test('C5 drops a story card that duplicates a landed card, unless its story is on disk unapproved', () => {
  const item = card({ source: 'story', story: 'acme-widgets-4', branch: 'feat/x' });
  assert.equal(closes(settleFor(item, facts({ runs: [], twin: () => 'bl_other000001' }))), 'C5');
  const blocked = settleFor(
    item,
    facts({ runs: [], twin: () => 'bl_other000001', storyBlocks: () => true }),
  );
  assert.equal(blocked.kind, 'offer');
});

test('C3 closes a card whose branch is settled and runs finished, and offers one whose branch is live, unknown or whose story blocks', () => {
  const item = card({ source: 'story', story: 'acme-widgets-4', branch: 'feat/x' });
  const settled = facts({
    runs: [],
    branch: () => ({ state: 'settled', why: 'its branch is gone from git and origin' }),
  });
  assert.equal(closes(settleFor(item, settled)), 'C3');
  assert.equal(settleFor(item, facts({ runs: [] })).kind, 'offer');
  assert.equal(settleFor(item, { ...settled, storyBlocks: () => true }).kind, 'offer');
  assert.equal(settleFor(item, { ...settled, runs: [run({ state: 'stopped' })] }).kind, 'offer');
  assert.equal(closes(settleFor(card({ branch: 'master', source: 'story' }), settled)), null);
});

test('a guard keeps the card whatever a rule says: hold, someday, a live session, the cool-off, a run open', () => {
  const done = facts({ runs: [] });
  assert.equal(settleFor(card({}, [{ op: 'hold', on: true }]), done).kind, 'keep');
  assert.equal(settleFor(card({}, [{ op: 'someday', on: true }]), done).kind, 'keep');
  assert.deepEqual(settleFor(card(), { ...done, liveSession: true }), {
    kind: 'keep',
    why: 'its session is live',
  });
  const fresh = card({ at: iso(DAY / 2) });
  assert.deepEqual(settleFor(fresh, done), { kind: 'keep', why: 'inside the cool-off' });
  const lately = run({ ended: new Date(NOW - DAY / 2) });
  assert.equal(settleFor(card(), facts({ runs: [lately] })).kind, 'keep');
  assert.deepEqual(settleFor(card({}, [{ op: 'drop' }]), done), { kind: 'keep', why: 'closed' });
});

test('each card is counted once: the first rule in order closes it, and only the rules named are tried', () => {
  const item = card({ pr: 9, branch: 'feat/x', story: 'acme-widgets-4', source: 'story' });
  const everything = facts({
    runs: [],
    pr: () => ({ state: 'merged', at: iso(DAY) }),
    twin: () => 'bl_other000001',
    branch: () => ({ state: 'settled', why: 'gone' }),
  });
  assert.equal(closes(settleFor(item, everything)), 'C4');
  assert.equal(closes(settleFor(item, everything, ['C5', 'C3'])), 'C5');
  assert.equal(closes(settleFor(item, everything, ['C3'])), 'C3');
  assert.equal(settleFor(item, everything, ['C1']).kind, 'offer');
});

const settledBranch = facts({
  runs: [],
  branch: () => ({ state: 'settled', why: 'its branch is gone from git and origin' }),
});

test('a card whose PR is open, or whose end GitHub has not said, is offered by C3 and C5 whichever rules are named', () => {
  const item = card({ source: 'story', story: 'acme-widgets-4', branch: 'feat/x', pr: 7 });
  const twin = { ...settledBranch, twin: () => 'bl_other000001' };
  for (const pr of [() => ({ state: 'open' as const }), () => null]) {
    for (const rules of [['C3'], ['C5'], ['C3', 'C5'], undefined] as const) {
      const outcome = settleFor(item, { ...twin, pr }, rules as SettleRule[] | undefined);
      assert.equal(outcome.kind, 'offer', String(rules));
    }
  }
});

test('C3 offers a card with a linked worktree on disk', () => {
  const item = card({ source: 'story', story: 'acme-widgets-4', branch: 'feat/x' });
  const held = settleFor(item, { ...settledBranch, worktree: () => 'its worktree /w is on disk' });
  assert.deepEqual(held, { kind: 'offer', why: 'its worktree /w is on disk' });
  assert.equal(closes(settleFor(item, settledBranch)), 'C3');
});

test('C4 does not close from a PR that ended before the card began, but takes one a moment before it was made', () => {
  const item = card({ pr: 9, branch: 'feat/x' });
  const ended = (ago: number) => facts({ runs: [], pr: () => ({ state: 'merged', at: iso(ago) }) });
  assert.equal(settleFor(item, ended(40 * DAY)).kind, 'offer');
  assert.equal(closes(settleFor(item, ended(10 * DAY + 2000))), 'C4');
  const closedLong = facts({ runs: [], pr: () => ({ state: 'closed', at: iso(40 * DAY) }) });
  assert.equal(settleFor(item, closedLong).kind, 'offer');
  const unknown = facts({ runs: [], pr: () => ({ state: 'merged', at: null }) });
  assert.equal(settleFor(item, unknown).kind, 'offer');
  const began = card({ pr: 9, branch: 'feat/x' }, [
    { op: 'start', branch: 'feat/x', at: iso(2 * DAY) },
  ]);
  assert.equal(settleFor(began, ended(5 * DAY)).kind, 'offer');
});

test('C4 drops a closed PR only when its story is not blocking; a merged PR is done either way', () => {
  const item = card({ pr: 9, branch: 'feat/x', source: 'story', story: 'acme-widgets-4' });
  const blocked = (pr: SettleFacts['pr']) => facts({ runs: [], pr, storyBlocks: () => true });
  const closed = settleFor(
    item,
    blocked(() => ({ state: 'closed', at: iso(DAY) })),
  );
  assert.equal(closed.kind, 'offer');
  const merged = settleFor(
    item,
    blocked(() => ({ state: 'merged', at: iso(DAY) })),
  );
  assert.equal(closes(merged), 'C4');
});
