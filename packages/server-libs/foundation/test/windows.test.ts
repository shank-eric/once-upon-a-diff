import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as liveness from '@once-upon-a-diff/terms/liveness';
import * as runs from '@once-upon-a-diff/terms/run-windows';
import { GITHUB_WINDOWS } from '../src/github-windows.ts';
import { ALL_WINDOWS, windowText } from '../src/windows.ts';

const numbers = (module: Record<string, unknown>) =>
  Object.keys(module).filter((name) => typeof module[name] === 'number');

test('ALL_WINDOWS lists every window of liveness.ts, run-windows.ts and GITHUB_WINDOWS, so doctor prints them all', () => {
  const listed = ALL_WINDOWS.map((row) => row.name).sort();
  const expected = [
    ...numbers(liveness),
    ...numbers(runs),
    ...Object.keys(GITHUB_WINDOWS).map((key) => `github.${key}`),
  ].sort();
  assert.deepEqual(listed, expected);
  assert.ok(ALL_WINDOWS.every((row) => row.millis > 0));
});

test('windowText reads a window as hours, minutes or seconds', () => {
  assert.deepEqual([24 * 3600_000, 30 * 60_000, 15_000, 2500].map(windowText), [
    '24 h',
    '30 min',
    '15 s',
    '2500 ms',
  ]);
});
