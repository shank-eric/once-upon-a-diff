import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import type { CardPhase } from '../src/queues/backlog/phase.ts';
import { backlogCards, mergeIntoWork } from '../src/queues/backlog/backlog/index.ts';

const card = (over: object = {}) =>
  ({ kind: 'work', title: 'old title', agents: [], ...over }) as never as Parameters<
    typeof mergeIntoWork
  >[0];
const view = (key: string) =>
  ({ key, name: key }) as never as Parameters<typeof mergeIntoWork>[2][0];
const item = {
  id: 'bl_1',
  title: 'the item',
  state: 'started' as const,
  landed_at: null,
  hold: false,
};

test('an item merged into a work card marks it, lists each agent once and titles a card with no PR or story', () => {
  const work = card({ from_backlog: [{ id: 'bl_0', title: 'earlier' }], agents: [view('a')] });
  mergeIntoWork(work, item, [view('a'), view('b'), view('b'), { name: 'keyless' } as never]);
  assert.deepEqual(work.from_backlog, [
    { id: 'bl_0', title: 'earlier' },
    { id: 'bl_1', title: 'the item', hold: 'off' },
  ]);
  assert.deepEqual(
    work.agents.map((one) => one.key),
    ['a', 'b', undefined],
    'a view with no key is nobody’s twin, so it is added',
  );
  assert.equal(work.title, 'the item');
});

test('a card with a PR or a story keeps its title, and a session card is never retitled', () => {
  const withPr = card({ pr: 7 });
  mergeIntoWork(withPr, item, []);
  assert.equal(withPr.title, 'old title');
  assert.deepEqual(withPr.from_backlog, [{ id: 'bl_1', title: 'the item', hold: 'off' }]);
  const withStory = card({ story: { id: 's' } });
  mergeIntoWork(withStory, item, []);
  assert.equal(withStory.title, 'old title');
  const session = card({ kind: 'session' });
  mergeIntoWork(session, item, []);
  assert.equal(session.title, 'old title');
});

test('a wait mark moves an idle work card a started item rides on to Agent checks, and leaves a running or landed one', () => {
  const waits = { id: 'bl_2', title: 'the other card' };
  const started = {
    id: 'bl_1',
    title: 'the item',
    state: 'started',
    branch: 'feat/x',
    repo: 'a/b',
    attached: { repo: 'a/b', branch: 'feat/x', at: '2026-01-01T00:00:00Z' },
  };
  const base = { id: 'bl_1', title: 'the item' } as never as Parameters<typeof backlogCards>[0][0];
  const items = [{ ...base, ...started, added_at: '2026-01-01T00:00:00Z' }] as never as Parameters<
    typeof backlogCards
  >[0];
  const phase = (row: string, column: string) =>
    ({ row, column, when: null, tried: false }) as never as CardPhase;
  const run = (column: string, wait?: typeof waits, placed?: CardPhase) => {
    const work = card({ column, detail: null });
    backlogCards(items, [], 0, {
      links: new Map(),
      views: new Map(),
      phases: new Map(placed ? [['bl_1', placed]] : []),
      homeOf: () => work,
      waits: new Map(wait ? [['bl_1', wait]] : []),
    });
    return work as never as { column: string; detail: string | null; story_ready?: true };
  };
  const idle = run('ready', waits);
  assert.equal(idle.column, 'checks');
  assert.equal(idle.detail, 'waits for the other card');
  assert.equal(run('ready').column, 'ready', 'no mark, no move');
  // built and checked (row 5a) is On hold and leaves it when the base lands (no wait mark: the card is where its own runs put it)
  const checked = run('ready', waits, phase('5a', 'hold'));
  assert.equal(checked.column, 'hold');
  assert.equal(checked.detail, 'waits for the other card');
  assert.equal(run('ready', undefined, phase('6', 'ready')).column, 'ready', 'the base landed');
  // a story parked for your review (row 1) with the base open is On hold, with the story-ready tag
  const parked = run('ready', waits, phase('1', 'ready'));
  // a parked story that still owes its critic is an agent's work: Agent checks, not On hold
  const owed = { ...phase('1', 'ready'), criticOwed: true } as never as CardPhase;
  assert.equal(run('ready', waits, owed).column, 'checks');
  assert.equal(parked.column, 'hold');
  assert.equal(parked.story_ready, true);
  assert.equal(checked.story_ready, undefined);
  // a critic still owed (row 5) is an agent's work: it stays in Agent checks
  assert.equal(run('ready', waits, phase('5', 'checks')).column, 'checks');
  for (const column of ['working', 'waiting', 'error', 'done']) {
    assert.equal(run(column, waits).column, column);
  }
});

test('a held item marks its card on, and a closed one carries no hold mark', () => {
  const held = card();
  mergeIntoWork(held, { ...item, hold: true }, []);
  assert.equal(held.from_backlog?.[0].hold, 'on');
  const landed = card();
  mergeIntoWork(landed, { ...item, landed_at: '2026-01-01T00:00:00Z' }, []);
  assert.equal(landed.from_backlog?.[0].hold, undefined);
});
