import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { defaultBranchOf, defaultBranchOfAsync } from '@once-upon-a-diff/adapters/git';
import { announceChange } from '@once-upon-a-diff/adapters/change-signal';
import { Board, noPrWatcher, STALE_BOARD_MS } from '../src/index.ts';
import { BUILD_LIMIT_MS } from '../src/constants.ts';
import type { StatusSource } from '@once-upon-a-diff/adapters/status-source';

const START = new Date('2026-11-24T12:00:00Z').getTime();

/** A board on a clock the test moves, whose status source can be held shut. */
function heldBoard(lines: string[] = [], buildLimitMs?: number) {
  const home = tmp('board-swr');
  const clock = { at: START };
  const gate = {
    open: true,
    fail: false,
    release: () => {},
    rejectHeld: (() => {}) as (reason: Error) => void,
    reads: 0,
  };
  const source: StatusSource = { name: 'registry', statuses: async () => new Map() };
  // the gate sits in the build, past the session sources (their keeper gives a failed or slow read the previous snapshot), so these tests drive the cache
  const beforeStages = async () => {
    gate.reads += 1;
    if (gate.fail) {
      throw new Error('boom');
    }
    if (!gate.open) {
      await new Promise<void>((resolve, reject) => {
        gate.release = resolve;
        gate.rejectHeld = reject;
      });
    }
  };
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source,
    now: () => new Date(clock.at),
    staleMs: STALE_BOARD_MS,
    log: (line) => lines.push(line),
    buildLimitMs,
    beforeStages,
  });
  return { board, clock, gate };
}

test('a poll after the 2 s window gets the last board at once while a build runs behind it, and says how old it is', async () => {
  const { board, clock, gate } = heldBoard();
  const first = await board.poll();
  assert.equal(first.staleForMs, 0, 'a fresh build is not stale');
  clock.at += 10_000;
  gate.open = false;
  const before = gate.reads;
  const stale = await board.poll(); // would never return if it waited on the held build
  assert.ok(stale.data === first.data, 'same board object');
  assert.equal(stale.staleForMs, 10_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(gate.reads > before, 'the rebuild started behind the answer');
  const again = await board.poll();
  assert.ok(again.data === first.data, 'a second poll does not start a second build');
  assert.equal(gate.reads, before + 1);
  gate.open = true;
  gate.release();
  await board.rebuild();
});

test('an action reads a fresh board after a soft invalidation, while the poll still gets the old one', async () => {
  const { board, clock } = heldBoard();
  const first = await board.snapshot();
  clock.at += 10_000;
  announceChange();
  const action = await board.snapshot();
  assert.ok(action !== first, 'an action waits for a new build');
  clock.at += 10_000;
  announceChange();
  const poll = await board.poll();
  assert.ok(poll.data === action, 'the poll is answered from the last build');
  assert.equal(poll.staleForMs, 10_000);
  await board.rebuild();
});

test('a kept board older than a minute is answered at once and starts exactly one background build', async () => {
  const { board, clock, gate } = heldBoard();
  const first = await board.poll();
  clock.at += 61_000;
  gate.open = false;
  const before = gate.reads;
  const old = await board.poll(); // would never return if it waited on the held build
  assert.ok(old.data === first.data, 'the kept board, at once');
  assert.equal(old.staleForMs, 61_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(gate.reads, before + 1, 'one background build');
  assert.ok((await board.poll()).data === first.data, 'a second poll starts no second build');
  assert.equal(gate.reads, before + 1);
  gate.open = true;
  gate.release();
  await board.rebuild();
});

test('a long build lands fresh: the next poll after it is not marked stale', async () => {
  const { board, clock, gate } = heldBoard();
  await board.poll();
  clock.at += 61_000;
  gate.open = false;
  await board.poll(); // starts the background build
  await new Promise((resolve) => setTimeout(resolve, 50));
  clock.at += 120_000; // the build takes two minutes
  gate.open = true;
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 100));
  clock.at += 1000;
  assert.ok(
    (await board.poll()).staleForMs <= 1000,
    'aged from when the build finished, not started',
  );
  await board.rebuild();
});

test('a failing background build is logged once and flagged in the answers, which keep the kept board', async () => {
  const lines: string[] = [];
  const { board, clock, gate } = heldBoard(lines);
  const first = await board.poll();
  clock.at += 10_000;
  gate.fail = true;
  const one = await board.poll(); // starts a build that fails
  assert.ok(one.data === first.data);
  await new Promise((resolve) => setTimeout(resolve, 100));
  clock.at += 10_000;
  const two = await board.poll();
  assert.ok(two.data === first.data, 'still the kept board');
  assert.ok(two.refreshError?.includes('boom'), 'the answer carries the failure');
  await new Promise((resolve) => setTimeout(resolve, 100));
  clock.at += 10_000;
  await board.poll();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(
    lines.filter((line) => line.includes('boom')).length,
    1,
    'logged once, not per poll',
  );
  gate.fail = false;
  await board.rebuild();
});

test('a build that never resolves is forgotten after the limit: the next poll starts a new build and says the refresh failed', async () => {
  const lines: string[] = [];
  const { board, clock, gate } = heldBoard(lines);
  const first = await board.poll();
  clock.at += 10_000;
  gate.open = false;
  await board.poll(); // starts a build that hangs
  await waitFor(() => gate.reads === 2, { label: 'the hung build reaching the source' });
  const hung = gate.release;
  clock.at += BUILD_LIMIT_MS - 20_000;
  assert.equal(
    (await board.poll()).refreshError,
    null,
    'inside the limit it is still the one build',
  );
  assert.equal(gate.reads, 2);
  clock.at += 20_000;
  const after = await board.poll();
  assert.ok(after.data === first.data, 'the kept board is still answered');
  assert.ok(after.refreshError?.includes('given up'), 'flagged as a failed refresh');
  await waitFor(() => gate.reads === 3, { label: 'a new build reaching the source' });
  assert.equal(lines.filter((line) => line.includes('given up')).length, 1);
  gate.open = true;
  gate.release(); // the new build lands
  hung(); // the late result is dropped
  await board.rebuild();
});

test('an awaited failing build logs nothing; a later background failure with the same message is logged once', async () => {
  const lines: string[] = [];
  const { board, clock, gate } = heldBoard(lines);
  gate.fail = true;
  await assert.rejects(board.poll(), /boom/); // first build: its error reaches the caller
  assert.equal(lines.length, 0, 'an awaited failure is not logged');
  gate.fail = false;
  const first = await board.poll();
  clock.at += 10_000;
  gate.fail = true;
  assert.ok((await board.poll()).data === first.data); // background build fails
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(
    lines.filter((line) => line.includes('boom')).length,
    1,
    'the background failure is logged once',
  );
  gate.fail = false;
  await board.rebuild();
});

test('a click-invalidated board is not served: the next poll waits for the fresh build', async () => {
  const { board } = heldBoard();
  const first = await board.poll();
  board.refresh();
  const next = await board.poll();
  assert.ok(next.data !== first.data, 'a poll after a click gets the new build');
  assert.equal(next.staleForMs, 0);
});

test('defaultBranchOfAsync answers what defaultBranchOf does: origin/HEAD, else main or master, else null', async () => {
  const { repo } = localRepo();
  assert.equal(await defaultBranchOfAsync(repo), null);
  assert.equal(defaultBranchOf(repo), null);
  git(repo, 'update-ref', 'refs/remotes/origin/master', 'HEAD');
  assert.equal(await defaultBranchOfAsync(repo), 'master');
  assert.equal(defaultBranchOf(repo), 'master');
  git(repo, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  assert.equal(await defaultBranchOfAsync(repo), 'trunk');
  assert.equal(defaultBranchOf(repo), 'trunk');
});

test('rebuild past the limit answers an error instead of waiting for the hung build', async () => {
  const { board, clock, gate } = heldBoard();
  await board.poll();
  clock.at += 10_000;
  gate.open = false;
  await board.poll(); // starts a build that hangs
  const hung = gate.release;
  clock.at += BUILD_LIMIT_MS;
  await assert.rejects(board.rebuild(), /given up/);
  gate.open = true;
  hung();
  await board.rebuild();
});

test('a forgotten build that fails late is ignored: no refresh error, no log line', async () => {
  const lines: string[] = [];
  const { board, clock, gate } = heldBoard(lines);
  await board.poll();
  clock.at += 10_000;
  gate.open = false;
  await board.poll(); // starts a build that hangs
  await waitFor(() => gate.reads === 2, { label: 'the hung build reaching the source' });
  const rejectHung = gate.rejectHeld;
  clock.at += BUILD_LIMIT_MS;
  await board.poll(); // forgets it, starts a new one
  await waitFor(() => gate.reads === 3, { label: 'the new build reaching the source' });
  gate.open = true;
  gate.release(); // the new build lands
  assert.ok(await board.idle());
  clock.at += 10_000;
  const ok = await board.poll();
  assert.equal(ok.refreshError, null);
  rejectHung(new Error('late boom'));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lines.filter((line) => line.includes('late boom')).length, 0);
  assert.equal((await board.poll()).refreshError, null);
});

test('a waiter joined before the build hangs gets the given-up error at the limit, and so does a rebuild', async () => {
  const { board, gate } = heldBoard([], 80);
  gate.open = false;
  const waiter = board.snapshot(); // nothing kept: waits on the build, which hangs
  const caught = assert.rejects(waiter, /given up/);
  await caught;
  const joined = board.rebuild(); // starts a fresh build behind a hung one: its waiter is limited too
  await assert.rejects(joined, /given up/);
  gate.open = true;
  gate.release();
});

test('after two forgotten builds are still hung, a later poll starts a build again', async () => {
  const lines: string[] = [];
  const { board, clock, gate } = heldBoard(lines);
  const first = await board.poll();
  clock.at += 10_000;
  gate.open = false;
  await board.poll(); // hangs
  await waitFor(() => gate.reads === 2, { label: 'the first hung build reading' });
  clock.at += BUILD_LIMIT_MS;
  await board.poll(); // forgets the first, a second hangs
  await waitFor(() => gate.reads === 3, { label: 'the second hung build reading' });
  const reads = gate.reads;
  clock.at += BUILD_LIMIT_MS;
  const held = await board.poll(); // forgets the second, starts a third
  assert.ok(held.data === first.data);
  await waitFor(() => gate.reads === reads + 1, { label: 'a new build starts' });
  assert.ok(lines.some((line) => line.includes('2 forgotten builds pending')));
  gate.open = true;
  gate.release();
});

test('a late waiter is released at build start + limit, not a full limit after it joined', async () => {
  const { board, gate } = heldBoard([], 400);
  gate.open = false;
  const started = Date.now();
  const first = assert.rejects(board.snapshot(), /given up/); // starts the build that hangs
  await new Promise((resolve) => setTimeout(resolve, 300));
  const joinedAt = Date.now();
  await assert.rejects(board.snapshot(), /given up/); // joins the same build at limit - 0.1 s
  const releasedAt = Date.now();
  await first;
  assert.ok(
    releasedAt - joinedAt < 250,
    `late waiter waited ${releasedAt - joinedAt} ms after joining`,
  );
  assert.ok(
    releasedAt - started < 700,
    `released ${releasedAt - started} ms after the build started`,
  );
  gate.open = true;
  gate.release();
});
