import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { fakeClock } from '@once-upon-a-diff/test-kit/wait';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { asyncReads, type AsyncReads } from '@once-upon-a-diff/adapters/stores/fs/files';
import { BlankSessions } from '@once-upon-a-diff/adapters/claude-sessions/blank-sessions';
import { SessionTitles } from '@once-upon-a-diff/adapters/claude-sessions/titles';
import {
  SessionSourcesKeeper,
  type SessionSourceInput,
  type SessionSources,
} from '../src/sessions/session-sources.ts';

const input = {} as SessionSourceInput;
const realInput = (reads: AsyncReads): SessionSourceInput => {
  const home = tmp('sources-budget');
  return {
    home,
    nowMs: 0,
    settings: { sessionsDir: home, larmorDir: null, projectsDir: home, it2Path: null },
    git: {},
    blank: new BlankSessions(),
    titles: new SessionTitles(),
    sourceOverride: { name: 'registry', statuses: async () => new Map() },
    reads,
  } as unknown as SessionSourceInput;
};
const snapshot = (name: string) => ({ sourceName: name }) as unknown as SessionSources;

test('a read past the budget gives the build the previous snapshot without waiting, and the slow read becomes the next one', async (ctx) => {
  const clock = fakeClock(ctx);
  const release: Array<() => void> = [];
  let calls = 0;
  const keeper = new SessionSourcesKeeper(() => {
    const count = ++calls;
    if (count === 1) {
      return Promise.resolve(snapshot('first'));
    }
    return new Promise((resolve) => release.push(() => resolve(snapshot(`slow${count}`))));
  }, 100);

  assert.equal(
    (await keeper.read(input)).sourceName,
    'first',
    'no snapshot yet: the first build waits for its read',
  );

  const second = keeper.read(input);
  clock.tick(100);
  assert.equal((await second).sourceName, 'first', 'over budget: the previous snapshot');

  const third = keeper.read(input);
  clock.tick(100);
  assert.equal((await third).sourceName, 'first', 'the slow read is joined, not restarted');
  assert.equal(calls, 2);

  release[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  const fourth = keeper.read(input);
  clock.tick(100);
  assert.equal((await fourth).sourceName, 'slow2', 'the finished slow read is the next snapshot');
});

test('a read inside the budget is used, and a failing read falls back to the snapshot', async (ctx) => {
  fakeClock(ctx);
  let count = 0;
  const keeper = new SessionSourcesKeeper(async () => {
    count++;
    if (count === 3) {
      throw new Error('boom');
    }
    return snapshot(`s${count}`);
  }, 100);
  assert.equal((await keeper.read(input)).sourceName, 's1');
  assert.equal((await keeper.read(input)).sourceName, 's2');
  assert.equal((await keeper.read(input)).sourceName, 's2', 'the failed read leaves the snapshot');
});

test('a failing read with a snapshot logs one line per streak of failures', async (ctx) => {
  fakeClock(ctx);
  const lines: string[] = [];
  let count = 0;
  const keeper = new SessionSourcesKeeper(
    async () => {
      count++;
      if (count === 2 || count === 3) {
        throw new Error(`boom${count}`);
      }
      return snapshot(`s${count}`);
    },
    100,
    (line) => lines.push(line),
  );
  await keeper.read(input);
  await keeper.read(input);
  await keeper.read(input);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lines.length, 1, 'one line for the streak');
  assert.match(lines[0]!, /boom2/);
  await keeper.read(input);
  assert.equal(lines.length, 1);
});

test('a read older than the budget by the build clock is not joined: a new one starts', async (ctx) => {
  const clock = fakeClock(ctx);
  let calls = 0;
  const keeper = new SessionSourcesKeeper(() => {
    const count = ++calls;
    return count === 2 ? new Promise(() => {}) : Promise.resolve(snapshot(`s${count}`));
  }, 100);
  const buildAt = (nowMs: number) => ({ nowMs }) as SessionSourceInput;
  await keeper.read(buildAt(0));
  const second = keeper.read(buildAt(10)); // never answers
  clock.tick(100);
  assert.equal((await second).sourceName, 's1');
  const late = buildAt(1000);
  assert.equal((await keeper.read(late)).sourceName, 's3', 'the hung read is left behind');
  assert.equal(calls, 3);
});

test('the real loader with slow async reads runs past the budget and the build gets the snapshot', async (ctx) => {
  const clock = fakeClock(ctx);
  const asked: string[] = [];
  const slow: AsyncReads = {
    readdir: (dir) => {
      asked.push(dir);
      return new Promise(() => {});
    },
    readFile: () => new Promise(() => {}),
  };
  const keeper = new SessionSourcesKeeper(undefined, 100);
  const first = await keeper.read(realInput(asyncReads));
  assert.deepEqual(first.live, []);
  const slowInput = realInput(slow);
  const second = keeper.read(slowInput);
  clock.tick(100);
  assert.equal(await second, first, 'the registry read never answers: the snapshot');
  assert.equal(
    asked.length,
    1,
    'the load went through the async reads (a sync read would skip them)',
  );
  assert.equal(asked[0], slowInput.settings.sessionsDir);
});
