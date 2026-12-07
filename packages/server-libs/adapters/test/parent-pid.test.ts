import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { parentPidOf } from '@once-upon-a-diff/adapters/os';

test('parentPidOf names the parent of a running process', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    assert.equal(parentPidOf(child.pid as number), process.pid);
    assert.equal(parentPidOf(process.pid), process.ppid);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
});

test('parentPidOf is null for a pid that is not running', () => {
  assert.equal(parentPidOf(2 ** 22 + 12345), null);
});
