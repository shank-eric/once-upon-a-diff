/**
 * The open, working and swept sets of run states live in terms/src/run-states.ts: no source file writes one out again, as a
 * list (`['running', 'plan', 'fixing']`) or as an `||` chain (`state === 'running' || state === 'plan'`). The one other list is
 * `OPEN_STATES` in the contracts' agent-states.ts: the five words a `state` event may carry (`review` included), not a run's state.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(path.resolve(import.meta.dirname, '../../../..'), 'packages');
const ALLOWED = new Set([
  'domain/terms/src/run-states.ts',
  'domain/contracts/src/files/agent-states.ts',
  // the board page's unit tests load the file in Node, where the page's `/assets/terms/` import does not resolve
  'client/web/public/board/backlog/started-chips.ts',
]);
const SET_CODED = [
  /'running',\s*'(waiting|plan|fixing|review)'/,
  /'plan',\s*'fixing'/,
  /\b(state|status)\s*===\s*'(running|waiting|plan|fixing)'\s*\|\|\s*\w[\w.]*\s*===\s*'(running|waiting|plan|fixing)'/,
];

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !['node_modules', 'test', 'dist'].includes(entry.name)) {
      yield* sources(full);
    } else if (entry.isFile() && full.endsWith('.ts')) {
      yield full;
    }
  }
}

test('no source writes out a set of run states outside run-states.ts', () => {
  const found: string[] = [];
  for (const file of sources(PACKAGES)) {
    const rel = path.relative(PACKAGES, file);
    if ((rel.includes('/src/') || rel.includes('/public/')) && !ALLOWED.has(rel)) {
      // a chain breaks across lines (prettier), so read the file with its line breaks folded
      const text = readFileSync(file, 'utf8').replace(/\s*\n\s*/g, ' ');
      for (const rule of SET_CODED) {
        const hit = rule.exec(text);
        if (hit) {
          found.push(`${rel}: ${hit[0]}`);
        }
      }
    }
  }
  assert.deepEqual(
    found,
    [],
    'use isOpenRunState, isWorkingRunState or isSweptRunState (terms/run-states.ts), or runIsOpen/runIsWorking',
  );
});
