/**
 * "Is this the same change" has one rule (stories/src/same-change.ts: `sameChange`, `sameCommitChange`,
 * `changeFingerprint`): carry, follow and landing call it. No other source compares patch-ids or content hashes, reuses its
 * lockfile rule (`isRegenerated`), or defines its own same-change function. Allowed: `patchIdOr` in carry-approval.ts and the lapse
 * note in lapse-changes.ts (they label how a lapse differs, never judge "same"), local-freshness.ts (hashes a file to tell whether it
 * changed since a story), the adapters, and diff.ts's own definition.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(path.resolve(import.meta.dirname, '../../../..'), 'packages');
const ALLOWED = [
  'server-libs/stories/src/same-change.ts',
  'server-libs/stories/src/hunk-coverage.ts',
  'server-libs/stories/src/diff.ts',
  'server-libs/core/src/features/review/lapse-changes.ts',
  'server-libs/core/src/features/review/local-freshness.ts',
  'server-libs/core/src/features/review/carry-approval.ts',
];
const OWN_RULE = [
  /\bpatchId\w*\s*\(/,
  /\bcontentHash\s*\(/,
  /\bisRegenerated\b/,
  /\b(function|const)\s+(same(Patch|Changes?|Commit\w*)|isRegenerated\w*)\b/,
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

/** The lines of `text` that write out a same-change rule (comments skipped). */
function ruleLines(text: string): string[] {
  return text.split('\n').flatMap((line, index) => {
    const code = line.replace(/\/\/.*$/, '');
    return !/^\s*(\*|\/\*)/.test(code) && OWN_RULE.some((rule) => rule.test(code))
      ? [`${index + 1}: ${line.trim()}`]
      : [];
  });
}

test('no source outside same-change.ts writes a second same-change rule', () => {
  const found: string[] = [];
  for (const file of sources(PACKAGES)) {
    const rel = path.relative(PACKAGES, file);
    if (
      rel.includes('/src/') &&
      !rel.startsWith('server-libs/adapters/') &&
      !ALLOWED.includes(rel)
    ) {
      found.push(...ruleLines(readFileSync(file, 'utf8')).map((line) => `${rel}:${line}`));
    }
  }
  assert.deepEqual(
    found,
    [],
    'call sameChange / sameCommitChange / changeFingerprint from stories/same-change',
  );
});

test('the scan catches a seeded second rule', () => {
  assert.equal(ruleLines('const same = patchId(repo, a) === patchId(repo, b);').length, 1);
  assert.equal(ruleLines('function samePatch(a, b) {}').length, 1);
  assert.equal(ruleLines('const regen = isRegenerated(a, b);').length, 1);
  assert.equal(ruleLines('// patchId(repo, a) is only a comment').length, 0);
  assert.equal(ruleLines('const ok = sameChange(repo, a, b);').length, 0);
});
