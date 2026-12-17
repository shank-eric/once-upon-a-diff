import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pack, unpack, mismatch } from './recording.ts';

const text = (...steps: string[][]) => steps.map((lines) => `${lines.join('\n')}\n`).join('\n');
const tricky = text(
  ['### one', '###x', '@@ 1 same, -1 +1 @@', '+plus', '-minus', 'same'],
  ['### two', '###x', '@@ 1 same, -1 +1 @@', '+plus', 'same', 'new'],
  ['### three', '###x', '@@ 1 same, -1 +1 @@', '+plus', 'same', 'new'],
);

test('a recording rebuilds the text it was packed from, lines starting ###, @@, + and - included', () => {
  assert.deepEqual(unpack('t', pack(tricky)).join('\n'), tricky.trimEnd() + '\n');
});

test('a step that changed nothing is its label alone', () => {
  assert.match(pack(tricky), /### three\n$/);
});

test('a hunk counts unchanged lines since the last hunk, so a line added at the top changes one number', () => {
  const body = Array.from({ length: 30 }, (_, i) => `l${i}`);
  const change = (top: string[]) =>
    pack(
      text(
        ['### a', ...top, ...body],
        ['### b', ...top, ...body.map((line) => (line === 'l25' ? 'x' : line))],
      ),
    );
  assert.ok(change([]).includes('@@ 25 same, -1 +1 @@'));
  assert.ok(change(['top']).includes('@@ 26 same, -1 +1 @@'));
});

test('text left over after the last hunk makes the recording damaged', () => {
  const rec = pack(tricky).replace('### three\n', '### three\nstray\n');
  assert.throws(
    () => unpack('rec', rec),
    /rec step 3 \(### three\): damaged recording.*UPDATE_SNAPSHOTS=1/,
  );
});

test('a - line that does not match the step before makes the recording damaged', () => {
  const rec = pack(tricky).replace('-minus', '-other');
  assert.throws(() => unpack('rec', rec), /rec step 2 .*damaged recording/);
});

test('a mismatch prints the first changed lines, - recorded and + now', () => {
  const message = mismatch('rec', pack(tricky), tricky.replace('new', 'newer'));
  assert.ok(message?.includes('- new\n') && message.includes('+ newer'));
  assert.equal(mismatch('rec', pack(tricky), tricky), null);
});
