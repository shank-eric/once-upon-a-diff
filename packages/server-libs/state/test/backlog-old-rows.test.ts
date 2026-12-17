/*
 * Old rows nothing writes now (a `claim`, an `attach` by 'backfill') still fold in backlog.jsonl.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldBacklog } from '../src/queues/backlog/index.ts';

const when = '2026-11-18T12:00:00.000Z';

test('a claim row gives the card its checkout and an attach row by backfill reads as any other', () => {
  const rows = [
    {
      op: 'add',
      id: 'bl_abc123',
      title: 'Old card',
      note: null,
      repo: 'acme/widgets',
      branch: null,
      by: 'test',
      at: when,
    },
    { op: 'claim', id: 'bl_abc123', agent: 'old-builder', worktree: '/w/old', by: 'cli', at: when },
    {
      op: 'attach',
      id: 'bl_abc123',
      repo: 'acme/widgets',
      branch: 'feat/old',
      by: 'backfill',
      at: when,
    },
  ];
  const [card] = foldBacklog(rows.map((row) => JSON.stringify(row)).join('\n'));
  assert.equal(card.worktree, '/w/old');
  assert.equal(card.attached?.branch, 'feat/old');
  assert.equal(card.attached?.repo, 'acme/widgets');
  assert.equal(card.someday, false);
  assert.equal('claim' in card, false);
});
