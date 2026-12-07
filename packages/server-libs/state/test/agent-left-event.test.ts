/** The `left` event (`agent left`): a done critic's findings left for the reader. It marks the run; a new state or finish clears it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldAgentEvents } from '../src/records/agents/events.ts';
import { findingsLeftForReader } from '../src/records/agents/ledger.ts';
import { readAgentEvent, type AgentEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { strictAgentEvent } from '@once-upon-a-diff/contracts/files/strict';

const whenOf = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 12, minutes)).toISOString();
const base = { id: 'aaaaaaaa:ou-c', sid8: 'aaaaaaaa', name: 'ou-c', by: 'cli' };
const start = (run: string, minutes: number, kind: 'critic' | 'author' = 'critic'): AgentEvent => ({
  ...base,
  op: 'start',
  run,
  kind,
  task: 't',
  at: whenOf(minutes),
});
const finish = (run: string, minutes: number, findings = 2): AgentEvent => ({
  ...base,
  op: 'finish',
  run,
  state: 'done',
  findings,
  outcome: 'ok',
  at: whenOf(minutes),
});
const left = (run: string | undefined, minutes: number): AgentEvent => ({
  ...base,
  op: 'left',
  ...(run ? { run } : {}),
  at: whenOf(minutes),
});

test('a left marks the finished critic run, and findingsLeftForReader reads it', () => {
  const [agent] = foldAgentEvents([start('r_1', 0), finish('r_1', 5), left('r_1', 30)]);
  assert.equal(agent.leftForReader?.toISOString(), whenOf(30));
  assert.equal(agent.state, 'done');
  assert.equal(agent.ended?.toISOString(), whenOf(5));
  assert.equal(findingsLeftForReader(agent), true);
});

test('the mark is no mark on a run still open, on no findings or on a non-critic', () => {
  const [open] = foldAgentEvents([start('r_1', 0), left('r_1', 3)]);
  assert.equal(open.leftForReader, undefined);
  const [none] = foldAgentEvents([start('r_1', 0), finish('r_1', 5, 0), left('r_1', 6)]);
  assert.equal(findingsLeftForReader(none), false);
  const [author] = foldAgentEvents([start('r_1', 0, 'author'), finish('r_1', 5), left('r_1', 6)]);
  assert.equal(findingsLeftForReader(author), false);
  const [noRun] = foldAgentEvents([start('r_1', 0), finish('r_1', 5), left(undefined, 6)]);
  assert.equal(noRun.leftForReader, undefined);
});

test('the agent resuming or finishing again after the hook ended it clears the mark', () => {
  const hooked: AgentEvent = { ...finish('r_1', 5), by: 'auto-finish' };
  const [again] = foldAgentEvents([
    start('r_1', 0),
    hooked,
    left('r_1', 6),
    { ...base, op: 'state', run: 'r_1', state: 'running', at: whenOf(7) },
  ]);
  assert.equal(again.leftForReader, undefined);
  const [refinished] = foldAgentEvents([
    start('r_1', 0),
    hooked,
    left('r_1', 6),
    finish('r_1', 8, 3),
  ]);
  assert.equal(refinished.leftForReader, undefined);
});

test('a left names its run: a restart keeps the mark only on the earlier run', () => {
  const [agent] = foldAgentEvents([
    start('r_1', 0),
    finish('r_1', 5),
    start('r_2', 10),
    left('r_1', 30),
  ]);
  assert.equal(agent.leftForReader, undefined);
  assert.equal(agent.earlier?.[0].leftForReader?.toISOString(), whenOf(30));
});

test('the left row reads, and the writer check wants its run id', () => {
  const line = { v: 1, ...left('r_aaaaaaaaaa', 30) };
  assert.equal(readAgentEvent(line)?.op, 'left');
  assert.deepEqual(strictAgentEvent(line), []);
  assert.ok(strictAgentEvent({ v: 1, ...left(undefined, 30) }).length > 0);
});
