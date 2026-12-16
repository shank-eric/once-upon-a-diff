/*
 * Joins are recorded, never inferred (ADR-26): the board's stages never pick a story or a run for a card by comparing times. A line
 * of packages/server-libs/board/src/stages that compares one of a story's or a card's times (built, approved, started, landed,
 * closed, reset, ended, created, published, merge-noticed) fails unless configs/joins-timing.allow.json names it with its reason. That list only shrinks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const STAGES = 'packages/server-libs/board/src/stages';
const TIME =
  /\b(built_at|builtMs|storyBuiltAt|approved_at|approvedMs|started_at|beganMs|landed_at|landedMs|closed_at|closedAtMs|reset_at|resetAtMs|ended_at|endedMs|created_at|createdMs|published_at|merge_noticed_at)\b/;
const COMPARISON = / (<=|>=|<|>) /;
const isComment = (line: string) => /^\s*(\/\/|\/?\*)/.test(line);

/** The lines of a source file that compare one of those times, trimmed. */
export function timeComparisons(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => !isComment(line) && TIME.test(line) && COMPARISON.test(line))
    .map((line) => line.trim());
}

test('no stage compares a story’s or a card’s times to join them, except the lines the allow list names', () => {
  const allowed: { file: string; line: string }[] = JSON.parse(
    readFileSync(path.join(REPO, 'configs/joins-timing.allow.json'), 'utf8'),
  );
  const found = readdirSync(path.join(REPO, STAGES))
    .filter((name) => name.endsWith('.ts'))
    .flatMap((name) =>
      timeComparisons(readFileSync(path.join(REPO, STAGES, name), 'utf8')).map((line) => ({
        file: `${STAGES}/${name}`,
        line,
      })),
    );
  const key = (one: { file: string; line: string }) => `${one.file}\0${one.line}`;
  const known = new Set(allowed.map(key));
  assert.deepEqual(
    found.filter((one) => !known.has(key(one))),
    [],
    'a stage compares times: record the join instead (ADR-26)',
  );
  const seen = new Set(found.map(key));
  assert.deepEqual(
    allowed.filter((one) => !seen.has(key(one))),
    [],
    'an allow list line is gone from the code: remove it from configs/joins-timing.allow.json',
  );
});

test('the scan catches a time comparison and skips comments', () => {
  assert.deepEqual(
    timeComparisons('if (builtMs > landedMs) {\n// builtMs > landedMs\n * landedMs < x'),
    ['if (builtMs > landedMs) {'],
  );
  assert.deepEqual(timeComparisons('if (endedMs > x || created_at < y) {'), [
    'if (endedMs > x || created_at < y) {',
  ]);
  assert.deepEqual(timeComparisons('const a = new Map<string, number>();'), []);
});
