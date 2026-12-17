import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedJsonReads, forgetGoneJson, readJsonCached } from '../src/stores/fs/json-file.ts';

test('a deleted file is forgotten, so it is read from disk again if it comes back', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ou-json-cache-'));
  const file = path.join(dir, 'meta.json');
  writeFileSync(file, '{"a":1}');
  readJsonCached(file);
  const reads = cachedJsonReads.count;
  readJsonCached(file);
  assert.equal(cachedJsonReads.count, reads, 'second read came from the cache');
  rmSync(file);
  forgetGoneJson();
  writeFileSync(file, '{"a":1}');
  readJsonCached(file);
  assert.equal(cachedJsonReads.count, reads + 1, 'the entry was dropped with its file');
});
