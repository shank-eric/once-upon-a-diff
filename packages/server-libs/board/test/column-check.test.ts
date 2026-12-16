import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardReadyOf, columnProblemsOf, type BoardOnly } from '../src/stages/column-check.ts';
import type { FileReadyFacts } from '@once-upon-a-diff/core/features/cards/ready-facts';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';

// invariant (c) on a built board: the column of a stored card is the one its files give (`card status`), or the board adds what only it knows
const NOW = Date.parse('2026-12-07T15:00:00Z');
const minutes = (count: number) => new Date(NOW - count * 60000);
const stored = {
  id: 'bl_a',
  title: 'a',
  state: 'started',
  source: 'backlog',
  repo: 'acme/widgets',
  branch: 'feat/a',
} as unknown as BacklogItem;
const built = {
  sid: 'abcdef01',
  name: 'author-a',
  card: 'bl_a',
  kind: 'author',
  state: 'done',
  started: minutes(60),
  ended: minutes(30),
  outcome: null,
} as unknown as LedgerAgent;

const boardOf = (column: string, more: Record<string, unknown> = {}) =>
  ({
    lanes: [
      {
        cards: [
          {
            id: 'backlog:bl_a',
            kind: 'backlog',
            column,
            backlog: { id: 'bl_a' },
            sessions: [],
            ...more,
          },
        ],
      },
    ],
  }) as unknown as BoardData;
const readyOf =
  (pr: 'open' | 'none' = 'none') =>
  (): FileReadyFacts => ({
    facts: { pr, pushed: pr === 'none' ? true : null },
    prNumber: null,
    answeredAt: null,
    unpushed: null,
    merged: false,
  });
const NOTHING: BoardOnly = { moved: new Set(), launched: new Map() };
const problems = (
  data: BoardData,
  more: { agents?: LedgerAgent[]; ready?: ReturnType<typeof readyOf>; only?: BoardOnly } = {},
) =>
  columnProblemsOf({
    data,
    stored: [stored],
    agents: more.agents ?? [built],
    stories: [],
    nowMs: NOW,
    settings: { repos: {}, doneHours: 1 },
    readyOf: more.ready ?? readyOf(),
    only: more.only ?? NOTHING,
  });
const run = (kind: string, state: string, started = 20) =>
  ({
    ...built,
    sid: `${kind}000000`.slice(0, 8),
    name: `${kind}-a`,
    kind,
    state,
    started: minutes(started),
    ended: state === 'running' ? undefined : minutes(started - 5),
  }) as unknown as LedgerAgent;
const says = (board: string, files: string) => [
  `bl_a is in ${board} on backlog:bl_a, card status says ${files}`,
];

test('a card in a column other than the one its files give is reported, and one in it is not', () => {
  assert.deepEqual(problems(boardOf('backlog')), says('backlog', 'checks'));
  assert.deepEqual(problems(boardOf('checks')), []);
});

test('a started card no run names has no column to compare', () => {
  assert.deepEqual(problems(boardOf('backlog'), { agents: [] }), []);
});

test('the board Ready or Ready to ship with nothing to back it is reported', () => {
  assert.deepEqual(problems(boardOf('ready')), says('ready', 'checks'));
  assert.deepEqual(problems(boardOf('ship')), says('ship', 'checks'));
  assert.deepEqual(problems(boardOf('working')), says('working', 'checks'));
});

test('the board Ready while a helper or a critic runs, or one is owed, is reported', () => {
  const helper = run('helper', 'running');
  assert.deepEqual(
    problems(boardOf('ready'), { agents: [built, helper] }),
    says('ready', 'checks'),
  );
  const critic = run('critic', 'running');
  assert.deepEqual(
    problems(boardOf('ready'), { agents: [built, critic] }),
    says('ready', 'checks'),
  );
});

test('a card the board knows more of than the files is not compared', () => {
  const cases: [string, Record<string, unknown>, BoardOnly?][] = [
    ['a live session', { sessions: [{ id: 's', status: 'idle' }] }],
    ['a session building', { building: { kind: 'story', since: null, by: null } }],
    [
      'agents a session launched',
      { id: 'abcdef01', kind: 'session' },
      { moved: new Set(), launched: new Map([['abcdef01', { running: [built] }]]) },
    ],
    ["someone else's open PR", { pr: { state: 'open', author: 'bot', mine: false } }],
    [
      'an open PR of yours with commits not pushed',
      { pr: { state: 'open', mine: true }, ahead: { count: 1, story: null } },
    ],
  ];
  for (const [what, more, only] of cases) {
    const card = boardOf('ready', more);
    assert.deepEqual(problems(card, { only }), [], what);
  }
  const moved = boardOf('ready');
  const only = { moved: new Set([moved.lanes[0]!.cards[0]! as never]), launched: new Map() };
  assert.deepEqual(problems(moved, { only }), []);
});

const checked = run('critic', 'done');

test('the PR answer the build read is the one the files use', () => {
  const agents = [built, checked];
  assert.deepEqual(problems(boardOf('pr_open'), { agents, ready: readyOf('open') }), []);
  assert.deepEqual(
    problems(boardOf('ready'), { agents, ready: readyOf('open') }),
    says('ready', 'pr_open'),
  );
});

test('a card held for a base whose review frees it is not reported', () => {
  const base = { ...stored, id: 'bl_base', branch: 'feat/base' } as BacklogItem;
  const waiting = { ...stored, waits_for: 'bl_base' } as unknown as BacklogItem;
  const found = (column: string) =>
    columnProblemsOf({
      data: boardOf(column),
      stored: [base, waiting],
      agents: [built, checked],
      stories: [],
      nowMs: NOW,
      settings: { repos: {}, doneHours: 1 },
      readyOf: readyOf(),
      only: NOTHING,
    });
  assert.deepEqual(found('ready'), []);
  assert.deepEqual(found('working'), says('working', 'hold'));
});

test('the PR number is the card’s own pr first, as card status reads it: a card whose branch was renamed still answers for its PR', () => {
  const info = { number: 7, state: 'open' };
  const ctx = {
    nowMs: NOW,
    facts: {
      looks: { movedPast: () => false },
      review: {
        branchPr: () => null,
        kickInfo: () => {},
        info: (_repo: string, number: number) => (number === 7 ? info : null),
      },
    },
  } as never;
  const answered = boardReadyOf(ctx, [])({ ...stored, pr: 7 } as BacklogItem, [built]);
  assert.equal(answered.prNumber, 7);
  assert.equal(answered.facts.pr, 'open');
});

test('a restarted card’s landed PR on another branch reads as no PR, and a run’s newer number beats it', () => {
  const infos: Record<number, unknown> = {
    5: { number: 5, state: 'merged', branch: 'feat/old', merged_at: '2026-12-01T00:00:00Z' },
    9: { number: 9, state: 'open', branch: stored.branch },
  };
  const ctx = {
    nowMs: NOW,
    facts: {
      looks: { movedPast: () => false },
      review: {
        branchPr: () => null,
        kickInfo: () => {},
        info: (_repo: string, number: number) => infos[number] ?? null,
      },
    },
  } as never;
  const landed = { ...stored, pr: 5 } as BacklogItem;
  const none = boardReadyOf(ctx, [])(landed, [built]);
  assert.equal(none.facts.pr, 'none');
  assert.equal(none.prNumber, null);
  const typed = { ...built, result: { pr: 9 } } as LedgerAgent;
  assert.equal(boardReadyOf(ctx, [])(landed, [typed]).prNumber, 9);
});
