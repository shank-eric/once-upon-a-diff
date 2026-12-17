/* The daily tidy: a stored agent card that is only the record of finished helper runs counts as closed, so its runs go a week after they ended and the card by the 30-day idle rule. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { compactLogs } from '../src/orchestration/bridge/compact-logs.ts';

const DAY = 24 * 3600 * 1000;
const NOW = new Date('2026-11-24T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

interface Run {
  name: string;
  kind?: string;
  end?: string | null;
  days?: number;
}
const rows = ({ name, kind = 'helper', end = 'done', days = 8 }: Run, card: string) =>
  [
    { op: 'start', run: `r_${name}`, kind, task: 't', card, at: ago(days + 1) },
    ...(end ? [{ op: 'finish', run: `r_${name}`, state: end, at: ago(days) }] : []),
  ]
    .map(
      (event) =>
        JSON.stringify({ v: 1, id: `abcd1234:${name}`, sid8: 'abcd1234', name, ...event }) + '\n',
    )
    .join('');

function home(runs: Run[], prepare: (backlog: BacklogStore, id: string) => void = () => {}) {
  const dir = tmp('compact-helper-record');
  const backlog = new BacklogStore(dir);
  const { id } = backlog.add({ title: 'helper', source: 'agent', at: ago(9) });
  prepare(backlog, id);
  writeFileSync(path.join(dir, 'agents.jsonl'), runs.map((run) => rows(run, id)).join(''));
  return { dir, id, backlog };
}
const compact = (dir: string, days = 0) =>
  compactLogs(dir, { now: new Date(NOW.getTime() + days * DAY), liveSessions: null });
const names = (dir: string) => readAgents(dir).agents.map((agent) => agent.name);

test('a helper ended 8 days ago is archived, and its card once 30 days idle', () => {
  const { dir, id, backlog } = home([{ name: 'h' }]);
  const report = compact(dir);
  assert.deepEqual(names(dir), [], report.join('\n'));
  assert.ok(!report.some((line) => line.includes('left alone')), report.join('\n'));
  assert.ok(backlog.items().some((item) => item.id === id));
  const later = compact(dir, 31);
  assert.ok(!later.some((line) => line.includes('left alone')), later.join('\n'));
  assert.deepEqual(backlog.items(), []);
});

test('a stopped helper is tidied too', () => {
  const { dir } = home([{ name: 'h', end: 'stopped' }]);
  compact(dir);
  assert.deepEqual(names(dir), []);
});

const KEPT: [string, Run[], ((backlog: BacklogStore, id: string) => void)?][] = [
  ['an open second run', [{ name: 'a' }, { name: 'b', end: null, days: 1 }]],
  ['an author run that finished naming it', [{ name: 'a' }, { name: 'b', kind: 'author' }]],
  ['a failed run nobody acknowledged', [{ name: 'a', end: 'failed' }]],
  ['a branch', [{ name: 'a' }], (backlog, id) => void backlog.start(id, { branch: 'feat/x' })],
  ['a hold', [{ name: 'a' }], (backlog, id) => void backlog.hold(id, true)],
  ['a someday mark', [{ name: 'a' }], (backlog, id) => void backlog.someday(id, true)],
  ['a listing', [{ name: 'a' }], (backlog, id) => void backlog.adopt(id, {})],
];
for (const [why, runs, prepare] of KEPT) {
  test(`its runs stay with ${why}`, () => {
    const { dir } = home(runs, prepare);
    const before = names(dir);
    compact(dir);
    assert.deepEqual(names(dir), before);
  });
}

test('a hold put on the card after its runs went keeps it', () => {
  const { dir, id, backlog } = home([{ name: 'h' }]);
  compact(dir);
  backlog.hold(id, true);
  const lines = readFileSync(backlog.file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const text = lines.map((e) => JSON.stringify(e.op === 'hold' ? { ...e, at: ago(5) } : e));
  writeFileSync(backlog.file, `${text.join('\n')}\n`);
  compact(dir, 31);
  assert.ok(backlog.items().some((item) => item.id === id));
});

test('an earlier run of one name on an open card does not stop the tidy', () => {
  const { dir, id, backlog } = home([]);
  const other = backlog.add({ title: 'real', source: 'backlog', at: ago(9) }).id;
  const event = (run: string, kind: string, days: number, extra: object) =>
    JSON.stringify({
      v: 1,
      id: 'abcd1234:h',
      sid8: 'abcd1234',
      name: 'h',
      run,
      op: kind,
      at: ago(days),
      ...extra,
    }) + '\n';
  writeFileSync(
    path.join(dir, 'agents.jsonl'),
    event('r1', 'start', 12, { kind: 'helper', task: 't', card: other }) +
      event('r1', 'finish', 11, { state: 'done' }) +
      event('r2', 'start', 10, { kind: 'helper', task: 't', card: id }) +
      event('r2', 'finish', 8, { state: 'done' }),
  );
  const report = compact(dir);
  assert.ok(!report.some((line) => line.includes('left alone')), report.join('\n'));
});

test('a card another open card waits for stays', () => {
  const { dir, id, backlog } = home([{ name: 'h' }]);
  const waiter = backlog.add({ title: 'next', source: 'backlog', at: ago(9) }).id;
  backlog.after(waiter, id, 'test');
  compact(dir);
  compact(dir, 31);
  assert.ok(backlog.items().some((item) => item.id === id));
});
