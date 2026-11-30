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
function heldBoard() {
  const home = tmp('board-swr');
  const clock = { at: START };
  const gate = { open: true, release: () => {}, reads: 0 };
  const source: StatusSource = {
    name: 'registry',
    statuses: async () => {
      gate.reads += 1;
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

test('a board a minute old or an invalidated one is waited for, not served stale', async () => {
  const { board, clock } = heldBoard();
  const first = await board.poll();
  clock.at += 61_000;
  const second = await board.poll();
  assert.ok(second.data !== first.data, 'too old: a fresh build');
  assert.equal(second.staleForMs, 0);
  board.refresh();
  assert.ok((await board.poll()).data !== second.data, 'after a change: a fresh build');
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
