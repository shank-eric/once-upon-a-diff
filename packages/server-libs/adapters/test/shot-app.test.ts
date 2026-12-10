// spawnGroup's stop() on a child that never started (a spawn `error`, so no pid): it must answer at once, not poll for the whole
// kill wait against its own process group. A real spawn with a missing cwd, no browser and no bridge.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { spawnGroup } from '../src/shot-app.ts';

describe('spawnGroup', () => {
  it('stops at once a command that could not be spawned, with no process group to wait for', async () => {
    const group = spawnGroup('true', {
      cwd: path.join(tmp('shot-app'), 'missing'),
      env: process.env,
      stdio: 'ignore',
    });
    group.child.on('error', () => undefined);
    assert.equal(group.child.pid, undefined);
    const started = Date.now();
    await group.stop();
    assert.ok(Date.now() - started < 500, 'stop() polled for a group that never existed');
  });
});
