/** The board build in a worker thread: the host (a stand-in worker for the hung and spinning cases, no real build) and a Board on both paths. */
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { NOW } from '@once-upon-a-diff/state/test/board-fixtures';
import { registrySource } from '../src/sessions/sources.ts';
import { Board, noPrWatcher } from '../src/board/index.ts';
import { PassHost } from '../src/board/worker-host.ts';
import type { PassReply, PassRequest } from '../src/board/pass.ts';

const stuck = new URL('./fixtures/stuck-worker.ts', import.meta.url);

const request = (nowMs: number): Omit<PassRequest, 'id'> => ({
  home: '/none',
  nowMs,
  settings: {} as PassRequest['settings'],
  repos: {},
  wire: {} as PassRequest['wire'],
  seen: [],
  listenerSessions: [],
  learn: false,
});

const spun = (reply: PassReply) => (reply as unknown as { spun: number }).spun;

test('a pass that hangs is stopped at the limit, and the next pass runs in a new thread', async () => {
  const host = new PassHost(stuck, 300);
  try {
    await assert.rejects(host.run(request(1)), /did not answer in \d+ min, restarted/);
    assert.equal(host.started, 1);
    assert.equal(spun(await host.run(request(3))), 3, 'the next pass is answered');
    assert.equal(host.started, 2, 'by a thread started again');
  } finally {
    await host.close();
  }
});

test('a pass that spins in the worker leaves the main thread free', async () => {
  const host = new PassHost(stuck, 10_000);
  const probe = monitorEventLoopDelay({ resolution: 10 });
  try {
    await host.run(request(3)); // started and warm
    probe.enable();
    assert.equal(spun(await host.run(request(2))), 2);
    probe.disable();
    assert.ok(probe.percentile(90) / 1e6 < 100, `loop p90 ${probe.percentile(90) / 1e6} ms`);
  } finally {
    await host.close();
  }
});

test('requests go one at a time, in order', async () => {
  const host = new PassHost(stuck, 10_000);
  try {
    const answers = await Promise.all([host.run(request(2)), host.run(request(3))]);
    assert.deepEqual(answers.map(spun), [2, 3]);
  } finally {
    await host.close();
  }
});

async function boardJson(home: string, worker: boolean | undefined): Promise<string> {
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => NOW,
    worker,
  });
  try {
    const data = await board.snapshot();
    return JSON.stringify(data);
  } finally {
    board.close();
  }
}

test('the worker and the main-thread build give the same board', async () => {
  const home = tmp('board-worker-same');
  new BacklogStore(home).add({ title: 'A card', repo: 'acme/widgets', by: 'board' });
  assert.equal(await boardJson(home, true), await boardJson(home, false));
});

test('board_worker false in config.json keeps the build on the main thread, and the default is the worker', async () => {
  const off = tmp('board-worker-off');
  writeJson(`${off}/config.json`, { port: 1, board_worker: false });
  const offBoard = new Board(off, new StoryStore({ home: off }), noPrWatcher, new Builds(off), {
    source: registrySource,
  });
  const onHome = tmp('board-worker-on');
  const onBoard = new Board(
    onHome,
    new StoryStore({ home: onHome }),
    noPrWatcher,
    new Builds(onHome),
    {
      source: registrySource,
    },
  );
  try {
    await offBoard.snapshot();
    await onBoard.snapshot();
    assert.equal(offBoard['builder']['host'], null, 'no thread was started');
    assert.equal(onBoard['builder']['host']?.started, 1, 'one thread was');
  } finally {
    offBoard.close();
    onBoard.close();
  }
});
