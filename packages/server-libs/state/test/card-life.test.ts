import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PHASE_ROWS, cardPhase, type PhaseRow } from '../src/queues/backlog/phase/index.ts';
import { AgentRegistry } from '../src/records/agents/registry/index.ts';
import type { LedgerAgent } from '../src/records/agents/ledger.ts';

// A card's life as one table: facts (its runs and the closing events that came) -> the row that decides, and its column.
// cardPhase is the table (phase/index.ts, PHASE_ROWS); this file drives it directly, one case per row, then each closing event.
const NOW = Date.parse('2026-11-16T15:00:00Z');
const minutes = (count: number) => new Date(NOW - count * 60000);
const run = (extra: Partial<LedgerAgent>): LedgerAgent => ({
  sid: 'abcdef01',
  name: 'self-aaaaaa',
  state: 'running',
  model: null,
  modelName: null,
  task: 't',
  started: minutes(60),
  ended: null,
  outcome: null,
  kind: 'author',
  ...extra,
});
const card = { state: 'started' as const, repo: 'acme/widgets', branch: 'feat/x' };
const author = (extra: Partial<LedgerAgent> = {}) =>
  run({ state: 'done', ended: minutes(30), ...extra });
const critic = (extra: Partial<LedgerAgent>) =>
  run({ kind: 'critic', name: 'review', state: 'done', ended: minutes(20), findings: 0, ...extra });
const teller = (extra: Partial<LedgerAgent> = {}) =>
  run({ kind: 'storyteller', name: 'story-x', lastEvent: minutes(1), ...extra });

interface Life {
  facts: string;
  item?: Parameters<typeof cardPhase>[0];
  runs: LedgerAgent[];
  waits?: boolean;
  row: PhaseRow;
  column: string | null;
}

const LIFE: Life[] = [
  { facts: 'an author is running', runs: [run({})], row: '1', column: 'working' },
  {
    facts: 'an author asks a question',
    runs: [run({ state: 'waiting' })],
    row: '1',
    column: 'waiting',
  },
  {
    facts: 'an author parked on its plan',
    runs: [run({ state: 'plan' })],
    row: '1',
    column: 'checks',
  },
  {
    facts: 'a research card has its research run running',
    item: { ...card, research: true },
    runs: [run({ kind: 'research', name: 'research-x' })],
    row: '1r',
    column: 'working',
  },
  {
    facts: 'set aside after its runs',
    item: { ...card, reset_at: minutes(10).toISOString() },
    runs: [author()],
    row: '1b',
    column: 'backlog',
  },
  {
    facts: 'a critic is open',
    runs: [author(), critic({ state: 'running', ended: null })],
    row: '2',
    column: 'checks',
  },
  {
    facts: 'the author failed',
    runs: [run({ state: 'failed', ended: minutes(5) })],
    row: '3',
    column: 'error',
  },
  { facts: 'a storyteller is running', runs: [author(), teller()], row: '3b', column: 'checks' },
  {
    facts: 'a helper is testing the built card',
    runs: [author(), run({ kind: 'helper', name: 'test-x', lastEvent: minutes(1) })],
    row: '3c',
    column: 'checks',
  },
  {
    facts: 'the critic found problems',
    runs: [author(), critic({ findings: 2 })],
    row: '4',
    column: 'checks',
  },
  {
    facts: 'built and checked, waits for another card',
    runs: [author(), critic({})],
    waits: true,
    row: '5a',
    column: 'hold',
  },
  {
    facts: 'built, waits for another card, critic owed',
    runs: [author()],
    waits: true,
    row: '5',
    column: 'checks',
  },
  { facts: 'built, no critic yet', runs: [author()], row: '5', column: 'checks' },
  { facts: 'built, critic passed', runs: [author(), critic({})], row: '6', column: 'ready' },
  {
    facts: 'no branch, work finished',
    item: { ...card, branch: null },
    runs: [author()],
    row: '7',
    column: 'done',
  },
  // the closing events: each takes a run out of the table by finishing it, and the card moves on
  {
    facts: 'the storyteller finished (its story published)',
    runs: [author(), critic({}), teller({ state: 'done', ended: minutes(1) })],
    row: '6',
    column: 'ready',
  },
  {
    facts: 'the author stopped (its session ended)',
    runs: [run({ state: 'stopped', ended: minutes(1) })],
    row: '3',
    column: 'backlog',
  },
  {
    facts: 'the author stopped (its session ended) with its commit recorded by the sweep',
    runs: [
      run({
        state: 'stopped',
        ended: minutes(1),
        result: { commit: 'a'.repeat(40), branch: 'feat/x' },
      }),
    ],
    row: '5',
    column: 'checks',
  },
];

// a question outlived by a later finished run of its kind: the closing event is another run's, not the asker's own
LIFE.push(
  {
    facts: 'an author’s old question, outlived by a later author that finished done',
    runs: [
      run({ name: 'asked', state: 'waiting', started: minutes(120) }),
      author({ name: 'later', started: minutes(60), ended: minutes(30) }),
    ],
    row: '5',
    column: 'checks',
  },
  {
    facts: 'an author’s question, with a later author still running',
    runs: [
      run({ name: 'asked', state: 'waiting', started: minutes(120) }),
      run({ name: 'later', started: minutes(60) }),
    ],
    row: '1',
    column: 'working',
  },
  {
    facts: 'an author’s question, with only a later helper finished (not its kind)',
    runs: [
      run({ name: 'asked', state: 'waiting', started: minutes(120) }),
      run({
        name: 'help',
        kind: 'helper',
        state: 'done',
        started: minutes(60),
        ended: minutes(30),
      }),
    ],
    row: '1',
    column: 'waiting',
  },
  {
    facts: 'an author’s question newer than the finished author before it',
    runs: [
      author({ name: 'earlier', started: minutes(120), ended: minutes(100) }),
      run({ name: 'asked', state: 'waiting', started: minutes(60) }),
    ],
    row: '1',
    column: 'waiting',
  },
  {
    facts: 'a critic’s old question, outlived by a later critic that finished done',
    runs: [
      author({ started: minutes(180), ended: minutes(150) }),
      critic({ name: 'asked-review', state: 'waiting', ended: null, started: minutes(120) }),
      critic({ name: 'later-review', started: minutes(60), ended: minutes(30) }),
    ],
    row: '6',
    column: 'ready',
  },
);

for (const life of LIFE) {
  test(`card life: ${life.facts}`, () => {
    const phase = cardPhase(life.item ?? card, life.runs, NOW, {
      skipsReview: false,
      waits: life.waits ?? false,
    });
    assert.equal(phase?.row, life.row);
    assert.equal(phase?.column, life.column);
  });
}

test('card life: every row of PHASE_ROWS is driven by a case above', () => {
  assert.deepEqual(
    [...new Set(LIFE.map((life) => life.row))].sort(),
    Object.keys(PHASE_ROWS).sort(),
  );
});

const registry = () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'card-life-'));
  return new AgentRegistry(home, { ledger: path.join(home, 'ledger.md'), progress: null });
};
const open = (
  reg: AgentRegistry,
  name: string,
  kind: 'author' | 'storyteller' | 'editor',
  sid = 'abcdef01',
) => reg.start({ name, sid, kind, task: 'x' });
const state = (reg: AgentRegistry, name: string) =>
  reg.agents().find((one) => one.name === name)?.state;

test('a session ending ends its running runs, leaves parked ones open, and never touches an editor, a standing helper or another session', () => {
  const reg = registry();
  open(reg, 'ou-a', 'author');
  open(reg, 'ou-q', 'author');
  reg.state('ou-q', { state: 'waiting', outcome: 'q?', sid: 'abcdef01' });
  open(reg, 'ou-p', 'author');
  reg.state('ou-p', { state: 'plan', outcome: 'plan', sid: 'abcdef01' });
  open(reg, 'story-x', 'storyteller');
  reg.state('story-x', { state: 'review', outcome: 'story', sid: 'abcdef01' });
  open(reg, 'ed', 'editor');
  reg.start({ name: 'clerk', sid: 'abcdef01', kind: 'helper', task: 'x', standing: true });
  open(reg, 'ou-a', 'author', '12345678');
  const ended = reg.endSessionRuns('abcdef01').map((one) => one.name);
  assert.deepEqual(ended, ['ou-a']);
  assert.equal(
    reg.agents().find((one) => one.name === 'ou-a' && one.sid === 'abcdef01')?.state,
    'stopped',
  );
  assert.equal(
    reg.agents().find((one) => one.name === 'ou-a' && one.sid === 'abcdef01')?.outcome,
    'its session ended',
  );
  assert.equal(
    reg.agents().find((one) => one.name === 'ou-a' && one.sid === '12345678')?.state,
    'running',
  );
  assert.equal(state(reg, 'ou-q'), 'waiting');
  assert.equal(state(reg, 'ou-p'), 'plan');
  assert.equal(state(reg, 'story-x'), 'waiting');
  for (const name of ['ed', 'clerk']) {
    assert.equal(state(reg, name), 'running');
  }
  assert.deepEqual(reg.endSessionRuns('abcdef01'), []);
});
