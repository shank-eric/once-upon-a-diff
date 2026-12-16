/** The labels `card status` prints (state's COLUMN_LABELS) are the headings the web board shows (columns/layout.ts): the two lists never drift. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMN_LABELS } from '@once-upon-a-diff/state/queues/backlog/phase';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const terms = /^\/assets\/terms\/([a-z0-9-]+)\.ts$/.exec(specifier);
    return nextResolve(
      terms ? import.meta.resolve(`@once-upon-a-diff/terms/${terms[1]}`) : specifier,
      context,
    );
  },
});
const { COLUMNS } = await import('@once-upon-a-diff/web/public/board/columns/layout.ts');

test("COLUMN_LABELS is the web board's column headings", () => {
  for (const { id, label } of COLUMNS) {
    assert.equal(COLUMN_LABELS[id], label, `the label of ${id}`);
  }
});

test('COLUMN_LABELS names every column, and only the idle lane is not a column of the web board', () => {
  const webIds = new Set(COLUMNS.map((column) => column.id));
  const missing = Object.keys(COLUMN_LABELS).filter((id) => !webIds.has(id as never));
  assert.deepEqual(missing, ['idle']);
});
