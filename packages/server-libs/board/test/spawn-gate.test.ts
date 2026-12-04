import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { KeptLooks, type LooksHost } from '../src/kept-looks.ts';
import { SLOW_CAP, SPAWN_CAP, SpawnGate, gatedRunner } from '../src/spawn-gate.ts';

/*
 * The board's git spawn gate: a burst of looks starts a few children at a time, one per turn of the event loop (a spawn
 * forks on the loop, so 40 in one tick stalled the bridge 100-220 ms). Pure: injected fake starts, no git.
 */

/** A start that holds until released and counts how many are in flight. */
function heldStarts() {
  const state = { inFlight: 0, most: 0, started: 0, releases: [] as (() => void)[] };
  const start = () => {
    state.started++;
    state.inFlight++;
    state.most = Math.max(state.most, state.inFlight);
    return new Promise<void>((resolve) => {
      state.releases.push(() => {
        state.inFlight--;
        resolve();
      });
    });
  };
  return { state, start };
}

test('the gate runs at most its cap of starts at once and starts the rest as they finish', async () => {
  const gate = new SpawnGate(3);
  const { state, start } = heldStarts();
  const all = Promise.all(Array.from({ length: 10 }, () => gate.run(start)));
  await waitFor(() => state.started === 3, { label: 'the first three starts', timeoutMs: 3000 });
  assert.equal(state.inFlight, 3);
  while (state.started < 10 || state.inFlight) {
    state.releases.shift()?.();
    await waitFor(() => state.releases.length || (state.started === 10 && !state.inFlight), {
      label: 'the next start or the end',
    });
    assert.ok(state.most <= 3, 'never more than the cap in flight');
  }
  await all;
  assert.equal(state.started, 10);
});

test('the gate starts one call per turn of the event loop, not a burst in one tick', async () => {
  const gate = new SpawnGate(50);
  let burst = 0;
  let sameTick = 0;
  let tick = 0;
  let lastTick = -1;
  let counting = true;
  const turn = () => {
    tick++;
    if (counting) {
      setImmediate(turn);
    }
  };
  setImmediate(turn);
  const calls = Array.from({ length: 12 }, () =>
    gate.run(async () => {
      sameTick = tick === lastTick ? sameTick + 1 : 0;
      burst = Math.max(burst, sameTick);
      lastTick = tick;
    }),
  );
  await Promise.all(calls);
  counting = false;
  assert.equal(burst, 0, 'no two starts ran in the same turn of the loop');
});

test('a failed start frees its slot and rejects its own call only', async () => {
  const gate = new SpawnGate(1);
  const failed = gate.run(async () => {
    throw new Error('boom');
  });
  const after = gate.run(async () => 'next');
  await assert.rejects(failed, /boom/);
  assert.equal(await after, 'next');
});

test('KeptLooks asks git for many checkouts at most the cap at once (fails without the gate)', async () => {
  const { state, start } = heldStarts();
  const host = {
    home: tmp('spawn-gate-looks'),
    options: {
      worktreeListRun: async () => {
        await start();
        return { code: 0, stdout: '', stderr: '', killed: false };
      },
    },
    invalidate: () => undefined,
    invalidateSoft: () => undefined,
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  const now = Date.now();
  const asked = Promise.all(
    Array.from({ length: SPAWN_CAP * 4 }, (_, index) =>
      looks.lookups.worktreesOf(`/checkout-${index}`, now),
    ),
  );
  await waitFor(() => state.started === SPAWN_CAP, { label: 'the first starts', timeoutMs: 3000 });
  while (state.started < SPAWN_CAP * 4 || state.inFlight) {
    state.releases.shift()?.();
    await waitFor(
      () => state.releases.length || (state.started === SPAWN_CAP * 4 && !state.inFlight),
      {
        label: 'the next start or the end',
      },
    );
  }
  await asked;
  assert.equal(state.started, SPAWN_CAP * 4);
  assert.ok(state.most <= SPAWN_CAP, `at most ${SPAWN_CAP} git calls in flight, saw ${state.most}`);
  await looks.idle();
});

test('held ahead looks at the slow cap never delay a quick look (fails when they share the gate)', async () => {
  const held = heldStarts();
  const host = {
    home: tmp('spawn-gate-slow-looks'),
    gate: new SpawnGate(1),
    options: {
      aheadOf: async () => {
        await held.start();
        return { count: 0, diverged: false };
      },
      worktreeListRun: async () => ({ code: 0, stdout: '', stderr: '', killed: false }),
    },
    invalidate: () => undefined,
    invalidateSoft: () => undefined,
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  const found = (index: number) => ({ story: null, checkout: `/checkout-${index}` });
  for (let index = 0; index < SLOW_CAP * 3; index++) {
    looks.lookups.aheadFor(found(index), 'branch');
  }
  await waitFor(() => held.state.started === SLOW_CAP, {
    label: 'the slow looks hold their gate',
    timeoutMs: 3000,
  });
  // the shared gate has one slot: a quick look still starts at once while the slow ones are held
  await looks.lookups.worktreesOf('/checkout-quick', Date.now());
  assert.equal(held.state.inFlight, SLOW_CAP);
  assert.equal(held.state.most, SLOW_CAP, 'the slow looks ran at most their own cap at once');
  while (held.state.releases.length || held.state.started < SLOW_CAP * 3) {
    held.state.releases.shift()?.();
    await waitFor(() => held.state.releases.length || held.state.started === SLOW_CAP * 3, {
      label: 'the next slow look',
    });
  }
  await looks.idle();
});

test('a held du walk takes no slot of the gate the quick git calls share', async () => {
  const gate = new SpawnGate(1);
  const slowGate = new SpawnGate(1);
  const held = heldStarts();
  const run = gatedRunner(gate, slowGate, async (cmd) => {
    if (cmd === 'du') {
      await held.start();
    }
    return { code: 0, stdout: cmd, stderr: '', killed: false, timedOut: false };
  });
  const walk = run('du', ['-sk', '/tree'], 1000);
  await waitFor(() => held.state.started === 1, { label: 'the du walk starts', timeoutMs: 3000 });
  const quick = await run('git', ['status'], 1000);
  assert.equal(quick.stdout, 'git', 'a quick call ran while du was held');
  held.state.releases.shift()?.();
  assert.equal((await walk).stdout, 'du');
});
