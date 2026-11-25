import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hunkMarks, markHtml, markPieces, wordDiff } from '../public/local/diff/wordmarks.ts';

const cut = (text: string, ranges: [number, number][]) =>
  ranges.map(([from, upto]) => text.slice(from, upto));

test('a changed line pair marks only the changed words', () => {
  const lines = [' keep', '-const total = price * 2;', '+const total = cost * 2;', ' tail'];
  const marks = hunkMarks(lines);
  assert.deepEqual(cut('const total = price * 2;', marks.get(1)!), ['price']);
  assert.deepEqual(cut('const total = cost * 2;', marks.get(2)!), ['cost']);
  assert.equal(marks.has(0), false);
});

test('pairs line by line as split does, and leaves the extra lines of a longer run unmarked', () => {
  const marks = hunkMarks(['-a one', '-b two', '+a ONE']);
  assert.deepEqual([...marks.keys()].sort(), [0, 2]);
});

test('a pair with little in common is skipped', () => {
  assert.equal(wordDiff('alpha beta gamma', 'zzz yyy xxx'), null);
});

test('hide whitespace leaves whitespace-only changes unmarked', () => {
  const diff = wordDiff('foo(a,  b)', 'foo(a, b)', true)!;
  assert.deepEqual(diff.del, []);
  assert.deepEqual(wordDiff('foo(a,  b)', 'foo(a, b)')!.del.length, 1);
});

test('marks compose with highlight.js spans and entities', () => {
  const html = '<span class="hljs-keyword">if</span> (a &lt; <span class="hljs-number">10</span>)';
  // text: "if (a < 10)": mark "a < 10" = offsets 4..10
  assert.equal(
    markHtml(html, [[4, 10]]),
    '<span class="hljs-keyword">if</span> (<mark class="ou-word">a &lt; </mark><span class="hljs-number"><mark class="ou-word">10</mark></span>)',
  );
});

test('plain text is cut into marked pieces', () => {
  assert.deepEqual(markPieces('abcdef', [[1, 3]]), [
    { text: 'a', marked: false },
    { text: 'bc', marked: true },
    { text: 'def', marked: false },
  ]);
});

test('a 1000-pair hunk is marked within the budget, or skipped', () => {
  const lines: string[] = [];
  for (let i = 0; i < 1000; i++) {
    lines.push(`-const value${i} = compute(alpha, beta, gamma, delta);`);
  }
  for (let i = 0; i < 1000; i++) {
    lines.push(`+const value${i} = compute(alpha, beta, gamma, epsilon);`);
  }
  const started = performance.now();
  const marks = hunkMarks(lines);
  assert.ok(performance.now() - started < 100);
  assert.ok(marks.size <= 800);
});

test('a very long line pair is skipped', () => {
  const long = 'word '.repeat(300);
  assert.equal(wordDiff(`${long}a`, `${long}b`), null);
});
