import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { defaultBranchOf, defaultBranchOfAsync } from '@once-upon-a-diff/adapters/git';
import { announceChange } from '@once-upon-a-diff/adapters/change-signal';
import { Board, noPrWatcher, STALE_BOARD_MS } from '../src/board/index.ts';
import type { StatusSource } from '@once-upon-a-diff/adapters/status-source';

const START = new Date('2026-11-24T12:00:00Z').getTime();

/** A board on a clock the test moves, whose status source can be held shut. */
function heldBoard(lines: string[] = []) {
  const home = tmp('board-swr');
  const clock = { at: START };
  const gate = { open: true, fail: false, release: () => {}, reads: 0 };
  const source: StatusSource = {
    name: 'registry',
    statuses: async () => {
      gate.reads += 1;
      if (gate.fail) {
        throw new Error('boom');
      }
      if (!gate.open) {
        await new Promise<void>((resolve) => (gate.release = resolve));
      }
      return new Map();
    },
  };
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source,
    now: () => new Date(clock.at),
    staleMs: STALE_BOARD_MS,
    log: (line) => lines.push(line),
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

test('an invalidated board is waited for, not served stale', async () => {
  const { board } = heldBoard();
  const first = await board.poll();
  board.refresh();
  assert.ok((await board.poll()).data !== first.data, 'after a change: a fresh build');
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
