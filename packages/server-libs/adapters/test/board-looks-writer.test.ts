import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BoardLooksWriter, readBoardLooks, type BoardLooks } from '../src/stores/board-looks.ts';
import { writeFileAtomicAsync } from '../src/stores/fs/json-file.ts';

const home = () => mkdtempSync(path.join(os.tmpdir(), 'ou-looks-writer-'));

/** A looks value with `count` tips, so a write of one is much bigger than a write of another. */
const looksOf = (count: number): BoardLooks => ({
  moves: {},
  tips: Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `tip-${count}-${i}`,
      { at: count, tip: 'c'.repeat(40) },
    ]),
  ),
  aheads: {},
});

test('two quick writes land in order: the file ends with the later content, though the earlier one is bigger', async () => {
  const dir = home();
  const writer = new BoardLooksWriter(dir);
  writer.write(looksOf(20_000));
  writer.write(looksOf(3));
  await writer.close();
  assert.deepEqual(readBoardLooks(dir), looksOf(3));
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    [],
    'no temp file is left behind',
  );
});

test('close() waits for a pending write, and the write is in the file once it resolves', async () => {
  const dir = home();
  const writer = new BoardLooksWriter(dir);
  writer.write(looksOf(5));
  assert.deepEqual(readBoardLooks(dir).tips, {}, 'nothing is written synchronously');
  await writer.close();
  assert.deepEqual(readBoardLooks(dir), looksOf(5));
});

test('a write that fails does not stop the next one', async () => {
  const dir = home();
  const writer = new BoardLooksWriter(path.join(dir, 'missing', 'folder'));
  writer.write(looksOf(1));
  await writer.close(); // resolves, the failure is dropped
  const ok = new BoardLooksWriter(dir);
  ok.write(looksOf(2));
  await ok.close();
  assert.deepEqual(readBoardLooks(dir), looksOf(2));
});

test('writeFileAtomicAsync gives a new file the asked mode and an old file keeps its own', async () => {
  const dir = home();
  const secret = path.join(dir, 'secret.json');
  await writeFileAtomicAsync(secret, '{}', 0o600);
  assert.equal(statSync(secret).mode & 0o777, 0o600);
  await writeFileAtomicAsync(secret, '{"a":1}');
  assert.equal(statSync(secret).mode & 0o777, 0o600);
});
