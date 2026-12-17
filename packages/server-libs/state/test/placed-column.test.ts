import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placedColumn } from '../src/queues/backlog/cards/index.ts';
import type { CardPhase } from '../src/queues/backlog/phase/index.ts';

// placedColumn: where a work card ends once its own column meets the item's hold mark and `backlog after` wait (the board and `card status` share it)
const phase = (extra: Partial<CardPhase>): CardPhase => ({
  column: 'ready',
  when: null,
  tried: false,
  row: '6',
  ...extra,
});
const base = { id: 'bl_base', title: 'The base' };

test('a hold mark moves any column to On hold, whatever it waits for', () => {
  assert.deepEqual(placedColumn({ column: 'ship', held: true, waits: base }), { column: 'hold' });
});

test('a wait on an idle column with a built and checked card holds it, labeled "waits for"', () => {
  assert.deepEqual(
    placedColumn({ column: 'ready', held: false, waits: base, phase: phase({ row: '5a' }) }),
    {
      column: 'hold',
      detail: 'waits for The base',
    },
  );
});

test('a wait on a card parked on its story review holds it with the story ready', () => {
  assert.deepEqual(
    placedColumn({ column: 'ready', held: false, waits: base, phase: phase({ row: '1' }) }),
    { column: 'hold', detail: 'waits for The base', story_ready: true },
  );
});

test('a wait with a critic owed is Agent checks', () => {
  assert.deepEqual(
    placedColumn({
      column: 'idle',
      held: false,
      waits: base,
      phase: phase({ row: '5', column: 'checks' }),
    }),
    { column: 'checks', detail: 'waits for The base' },
  );
});

test('a released base keeps the column and says only shipping waits', () => {
  assert.deepEqual(
    placedColumn({ column: 'ready', held: false, waits: { ...base, released: true } }),
    {
      column: 'ready',
      detail: 'ships after The base',
    },
  );
});

test('a column that is not idle is untouched by a wait', () => {
  for (const column of ['working', 'error', 'back', 'checks', 'waiting'] as const) {
    assert.deepEqual(placedColumn({ column, held: false, waits: base }), { column });
  }
});
