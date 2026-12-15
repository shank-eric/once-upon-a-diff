import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardColumnOf, fileColumnsOf } from '../src/features/cards/card-column.ts';
import type { FileReadyFacts } from '../src/features/cards/ready-facts.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { CardPhase } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';

// the column the files give a card (`card status`): the story rules of boardColumnOf, and which cards the board check leaves out
const NOW = Date.parse('2026-12-07T15:00:00Z');
const minutes = (count: number) => new Date(NOW - count * 60000);
const item = (id: string, more: Partial<BacklogItem> = {}) =>
  ({
    id,
    title: id,
    state: 'started',
    source: 'backlog',
    repo: 'acme/widgets',
    branch: `feat/${id}`,
    ...more,
  }) as unknown as BacklogItem;
const author = (card: string) =>
  ({
    sid: 'abcdef01',
    name: `author-${card}`,
    card,
    kind: 'author',
    state: 'done',
    started: minutes(60),
    ended: minutes(30),
    outcome: null,
  }) as unknown as LedgerAgent;
const story = (more: Record<string, unknown>) =>
  ({ id: 's', branch: 'feat/a', repo: 'acme/widgets', ...more }) as unknown as InboxLocalStory;
const ready = (pr: 'open' | 'none' | 'unknown', merged = false): FileReadyFacts => ({
  facts: { pr, pushed: pr === 'none' ? true : null },
  prNumber: null,
  answeredAt: null,
  unpushed: null,
  merged,
});
const board = (over: { phase: CardPhase; stories: InboxLocalStory[]; ready: FileReadyFacts }) =>
  boardColumnOf({ item: item('a'), runs: [], waits: undefined, ...over })?.column;

test('an approved local story is Ready to ship, an unreviewed one Ready, and an open PR keeps its own column', () => {
  const phase = { column: 'checks', row: '5' } as CardPhase;
  assert.equal(
    board({ phase, ready: ready('none'), stories: [story({ approved_at: 'x' })] }),
    'ship',
  );
  assert.equal(board({ phase, ready: ready('none'), stories: [story({})] }), 'ready');
  assert.equal(
    board({ phase, ready: ready('open'), stories: [story({ approved_at: 'x' })] }),
    'checks',
  );
  assert.equal(
    board({
      phase: { column: 'checks', row: '3c' } as CardPhase,
      ready: ready('none'),
      stories: [story({})],
    }),
    'checks',
  );
  assert.equal(
    board({
      phase: { column: 'done', row: '7' } as CardPhase,
      ready: ready('none', true),
      stories: [],
    }),
    'done',
  );
});

const settings = { repos: {}, doneHours: 1 };
const run = (kind: string, state: string, started: number) =>
  ({
    sid: 'abcdef01',
    name: `${kind}-a`,
    card: 'a',
    kind,
    state,
    started: minutes(started),
    ended: state === 'running' ? null : minutes(started - 5),
  }) as unknown as LedgerAgent;
const column = (runs: LedgerAgent[], stories: InboxLocalStory[]) => {
  const one = item('a', { story: 's' });
  const found = fileColumnsOf({
    settings,
    items: [one],
    cards: [one],
    agents: runs,
    stories,
    nowMs: NOW,
    readyOf: () => ready('none'),
  });
  return found.get('a');
};

test('a story does not override a critic running or an author at its plan', () => {
  assert.equal(column([author('a'), run('critic', 'running', 20)], [story({})]), 'checks');
  assert.equal(
    column([author('a'), run('critic', 'running', 20)], [story({ approved_at: 'x' })]),
    'checks',
  );
  assert.equal(column([{ ...run('author', 'plan', 20), ended: null }], [story({})]), 'checks');
  assert.equal(column([author('a')], [story({})]), 'ready');
});

test('a failed critic or storyteller holds the card in Error as the board does, an acknowledged one does not', () => {
  const failed = run('critic', 'failed', 20);
  assert.equal(column([author('a'), failed], [story({})]), 'error');
  assert.equal(column([author('a'), run('storyteller', 'failed', 20)], [story({})]), 'error');
  assert.equal(column([author('a'), { ...failed, acked: minutes(1) }], [story({})]), 'ready');
});

test('a built card has its column; a merged card is left out', () => {
  const found = fileColumnsOf({
    settings,
    items: [item('a'), item('m')],
    cards: [item('a'), item('m')],
    agents: [author('a'), author('m')],
    stories: [],
    nowMs: NOW,
    readyOf: (one) => ready('none', one.id === 'm'),
  });
  assert.equal(found.get('a'), 'checks');
  assert.ok(!found.has('m'), "a merged PR is the board's to land");
});

test('the facts the build passes in are the ones used, not a file read', () => {
  const one = item('a', { story: 's' });
  const columnFor = (pr: 'open' | 'none') =>
    fileColumnsOf({
      settings,
      items: [one],
      cards: [one],
      agents: [author('a'), run('critic', 'done', 20)],
      stories: [],
      nowMs: NOW,
      readyOf: () => ready(pr),
    }).get('a');
  assert.equal(columnFor('open'), 'pr_open');
  assert.notEqual(columnFor('none'), 'pr_open');
});
