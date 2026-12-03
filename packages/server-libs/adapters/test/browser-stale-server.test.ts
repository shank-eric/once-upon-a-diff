// launchShooter refuses to start when something already answers at `ready` (an older run's app), before it spawns anything or
// loads a browser. A local http server stands in for the stale app: no browser, no spawned command.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchShooter } from '../src/browser.ts';

describe('launchShooter with a stale app', () => {
  it('throws instead of shooting an app it did not start', async () => {
    const stale = http.createServer((_req, res) => res.end('old'));
    await new Promise<void>((resolve) => stale.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = stale.address() as AddressInfo;
      await assert.rejects(
        launchShooter({ start: 'exit 1', ready: `http://127.0.0.1:${port}/` }, process.cwd()),
        /already answers/,
      );
    } finally {
      stale.close();
    }
  });
});
