/**
 * A card answers its own state questions (state/src/queues/backlog/cards/state.ts): no source file writes out `state === 'dropped'`
 * or reads `landed_at` as a yes/no (the closed and landed tests). The cards/state.ts module and the backlog fold (between its
 * `card-state-fold` markers, which writes those fields) are the only places that read them raw. A time is `shippedAt` (`Date.parse(x.landed_at ?? '')` is a read of it too). The hold, someday and reset-at marks are the same: ask `isOnHold`, `isSomeday` or `resetAtMs` (a call to a store's own
 * `.hold(` or `.someday(` method, a CLI option such as `opts.someday` and a usage name such as `board.someday.toggle` are not reads of a card). A card's shipped time is `shippedAt`, not `shippedAtMs(x.landed_at)` or `Date.parse(x.landed_at)`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(path.resolve(import.meta.dirname, '../../../..'), 'packages');
const MODULE = 'server-libs/state/src/queues/backlog/cards/state.ts';
const FOLD = /card-state-fold:start[\s\S]*?card-state-fold:end/;
const OPEN_CODED = [
  /\bstate\s*[!=]==\s*'dropped'/,
  /!!?[\w.?]+\.landed_at\b(?!\s*\?\?)/,
  /\.landed_at\s*(&&|\|\||\?\s)/,
  /\bif \([\w.?]*\.landed_at\)/,
  /(?<!\bopts)\.(hold|someday|reset_at)\b(?!\s*\(|\.\w|')/,
  /\bparked_at\b/,
  /\b(shippedAtMs|Date\.parse)\([^)]*\.landed_at\b/,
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

test('no source writes out a card state check outside cards/state.ts and the backlog fold', () => {
  const found: string[] = [];
  for (const file of sources(PACKAGES)) {
    const rel = path.relative(PACKAGES, file);
    if (rel.includes('/src/') && rel !== MODULE) {
      const text = readFileSync(file, 'utf8').replace(FOLD, '');
      text.split('\n').forEach((line, index) => {
        const code = line.replace(/\/\/.*$/, '');
        if (!/^\s*(\*|\/\*)/.test(code) && OPEN_CODED.some((rule) => rule.test(code))) {
          found.push(`${rel}:${index + 1}: ${line.trim()}`);
        }
      });
    }
  }
  assert.deepEqual(
    found,
    [],
    'use isDropped, isLanded, isClosed, isOnHold, isSomeday, resetAtMs, shippedAt or standingOf from cards/state.ts',
  );
});
