import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import {
  ownProcess,
  processRunning,
  sessionProcess,
  sessionStatus,
} from '@once-upon-a-diff/adapters/claude-sessions/registry-process';

/** A sessions folder with one entry for this test process. */
function registry(extra: Record<string, unknown> = {}): string {
  const dir = path.join(tmp('sessions'), 'sessions');
  mkdirSync(dir, { recursive: true });
  const entry = { pid: process.pid, sessionId: 'sess-a', status: 'idle', ...extra };
  writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify(entry));
  return dir;
}

test('ownProcess walks up the parent chain to the first pid with a running registry entry', () => {
  const dir = registry();
  const parents = new Map([
    [900001, 900002],
    [900002, process.pid],
  ]);
  assert.equal(ownProcess(dir, 900001, (pid) => parents.get(pid) ?? null)?.pid, process.pid);
  assert.equal(
    ownProcess(dir, 900001, () => null),
    null,
  );
});

test('sessionProcess finds the running process for a session id, and skips other ids and a missing folder', () => {
  const dir = registry();
  assert.equal(sessionProcess(dir, 'sess-a')?.pid, process.pid);
  assert.equal(sessionProcess(dir, 'sess-b'), null);
  assert.equal(sessionProcess(path.join(dir, 'nope'), 'sess-a'), null);
});

test('an entry whose procStart another process started at is not the running one', () => {
  const dir = registry({ procStart: 'Thu Jan  1 00:00:00 1970' });
  assert.equal(sessionProcess(dir, 'sess-a'), null);
});

test('sessionStatus reads the status of the entry the process wrote, null for a torn or other entry', () => {
  const proc = { pid: process.pid, procStart: undefined };
  const dir = registry({ statusUpdatedAt: 5 });
  assert.deepEqual(sessionStatus(dir, proc), { status: 'idle', statusUpdatedAt: 5 });
  assert.equal(sessionStatus(registry(), proc), null); // no statusUpdatedAt
  assert.equal(sessionStatus(dir, { pid: process.pid, procStart: 'other' }), null);
});

test('processRunning looks at the pid, and with confirm at its start time too', () => {
  assert.equal(processRunning({ pid: process.pid, procStart: undefined }), true);
  assert.equal(processRunning({ pid: 2 ** 22 + 12345, procStart: undefined }), false);
  assert.equal(
    processRunning({ pid: process.pid, procStart: 'Thu Jan  1 00:00:00 1970' }, true),
    false,
  );
});
