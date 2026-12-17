import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { KeptLooks, type LooksHost } from '../src/kept-looks.ts';
import { TIPS_AT_ONCE } from '../src/constants.ts';

/* Twenty tips asked, six run at once: closing the board lets those six end and starts none of the queue, while idle() on an open board waits for all twenty. */

const COUNT = 20;
const keys = Array.from({ length: COUNT }, (_, index) => `feat/${index}`);

function heldBoard() {
  const started: string[] = [];
  const release: Array<() => void> = [];
  const host = {
    home: tmp('tip-looks-close'),
    options: {
      tipOf: (_repo: string, ref: string) => {
        started.push(ref);
        return new Promise((resolve) => {
          release.push(() => resolve({ tip: 'a'.repeat(40), killed: false }));
        });
      },
    },
    invalidate: () => undefined,
    invalidateSoft: () => undefined,
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  for (const key of keys) {
    looks.lookups.tipOf('acme/widgets', key);
  }
  const drain = async () => {
    while (looks.pending) {
      for (const done of release.splice(0)) {
        done();
      }
      await Promise.resolve();
    }
  };
  return { looks, started, drain };
}

test('after close, the tips still queued are not started', async () => {
  const { looks, started, drain } = heldBoard();
  assert.equal(started.length, TIPS_AT_ONCE);
  await looks.close();
  await drain();
  assert.equal(started.length, TIPS_AT_ONCE);
});

test('idle on an open board waits for the whole queue', async () => {
  const { looks, started, drain } = heldBoard();
  const idle = looks.idle();
  await drain();
  await idle;
  assert.equal(started.length, COUNT);
});
