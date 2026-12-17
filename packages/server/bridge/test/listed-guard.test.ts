/**
 * `BacklogStore.listed()` is for drawing what a person listed (the Backlog column, `backlog list`) and a few checks defined over
 * those cards. A reader that finds a card by its id, or decides whether a card is real work, takes `items()` (every stored card,
 * ADR-29): a `listed()` there misses a card an agent made, which is how a deploy once left such a card open. A new `listed()`
 * call in a source file outside this list fails here: use `items()`, or add the file with its reason.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(path.resolve(import.meta.dirname, '../../../..'), 'packages');
const LISTED_CALL = /\.listed\(\)|\['listed'\]/;

const ALLOWED: Record<string, string> = {
  'server/cli/src/commands/backlog-call.ts': '`adopt`, which lists a card an agent made',
  'server/cli/src/commands/backlog-show.ts': '`backlog list`',
  'server/cli/src/typed-repo.ts': 'the repos a person has cards on, for a typed repo name',
  'server-libs/core/src/features/runs/start/start-begin.ts':
    'the repos a person has cards on, for a typed repo name',
  'server-libs/core/src/features/runs/start/branch.ts':
    'the repos a person has cards on, for a typed repo name',
  'server-libs/board/src/actions.ts': 'the repos a person has cards on, for a typed repo name',
  'server-libs/core/src/orchestration/bridge/doctor.ts':
    'doctor`s card checks are defined over the listed cards (a listed card and an agent card on one branch are a duplicate pair)',
  'server-libs/core/src/orchestration/bridge/doctor/finding.ts':
    'the type of doctor`s listed cards',
};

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

function filesCalling(): string[] {
  const files: string[] = [];
  for (const file of sources(PACKAGES)) {
    const rel = path.relative(PACKAGES, file);
    if (rel.includes('/src/') && LISTED_CALL.test(readFileSync(file, 'utf8'))) {
      files.push(rel);
    }
  }
  return files.sort();
}

test('no source calls listed() outside the short allow list: a card is found by its id in items()', () => {
  const found = filesCalling();
  assert.deepEqual(
    found.filter((file) => !(file in ALLOWED)),
    [],
    'find a card by id with store.items().find(...); listed() only draws what a person listed',
  );
  assert.deepEqual(
    Object.keys(ALLOWED)
      .filter((file) => !found.includes(file))
      .sort(),
    [],
    'a file on the allow list no longer calls listed(): take it off',
  );
});
