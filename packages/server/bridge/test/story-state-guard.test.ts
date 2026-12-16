/**
 * A story answers its own state questions (stories/src/story-state.ts and story-carried.ts): no source reads an approval's `.lapsed` or `.carried`
 * property, the approval's age (`approvalFresh`, `APPROVED_DAYS`) or the automatic-mark set, or tests `reviewed_by ===`,
 * written out. The story-state and story-carried modules and the record's reader (stories/src/review-record.ts, which parses them from the file)
 * are the only places that touch them raw. Writers build what they write through `lapsedApproval`, `carriedApproval` and
 * `carriedNote`. (`moved.carried` on the board and a CLI result's `carried.from` are other things: only `.carried` on an
 * approval is refused, as `.carried?.` or `.carried.`, and the board never has one.)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(path.resolve(import.meta.dirname, '../../../..'), 'packages');
const ALLOWED = [
  'server-libs/stories/src/story-state.ts',
  'server-libs/stories/src/story-carried.ts',
  'server-libs/stories/src/review-record.ts',
];
const OPEN_CODED = [
  /\.lapsed\b/,
  /\.carried\??\./,
  /\bapprovalFresh\b/,
  /\bAPPROVED_DAYS\b/,
  /\bAUTO_(DONE|MARKS)\b/,
  /\breviewed_by\s*[!=]==/,
  /'pr',\s*'delivered'/,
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

test('no source writes out a story state rule outside story-state.ts and the record’s reader', () => {
  const found: string[] = [];
  for (const file of sources(PACKAGES)) {
    const rel = path.relative(PACKAGES, file);
    if (rel.includes('/src/') && !ALLOWED.includes(rel)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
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
    'use isLapsed, namesHead, approvalOf, isAutoMark or isReviewedStory from story-state.ts, or carriedFrom from story-carried.ts',
  );
});
