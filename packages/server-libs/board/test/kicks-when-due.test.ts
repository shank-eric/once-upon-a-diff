import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { applyKicks, GitFacts, LookFacts, type Kick } from '../src/facts.ts';
import { KeptLooks, type LooksHost, type LooksSnapshot } from '../src/kept-looks.ts';
import { AHEAD_MS, REPO_LOOK_MS, TIP_MS } from '../src/board/constants.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { WorktreeScanner } from '../src/worktrees/worktrees.ts';

/*
 * A build's reads of the kept looks kick a live look only for what is due (not looked at lately): pure data and a real KeptLooks
 * with stubbed git calls and a stubbed clock, no bridge, no real git.
 */

const emptySnapshot = (): LooksSnapshot => ({
  aheads: new Map(),
  diverged: new Set(),
  moves: new Map(),
  lastMoved: new Map(),
  tips: new Map(),
  fresh: { tips: new Set(), aheads: new Set(), moves: new Set() },
});

const found = (checkout: string) => ({ story: null, checkout });

test('reads of fresh answers kick nothing; a stale tip, a stale ahead, an unanswered move and a stale repo kick once each', async () => {
  const data = emptySnapshot();
  for (const key of ['/a\0HEAD', '/b\0HEAD']) {
    data.tips.set(key, 'abc');
  }
  data.aheads.set('/a\0x', 1);
  data.aheads.set('/b\0x', 1);
  data.moves.set('t\0new', true);
  data.moves.set('u\0new', null);
  data.lastMoved.set('t', true);
  data.fresh = {
    tips: new Set(['/a\0HEAD']),
    aheads: new Set(['/a\0x']),
    moves: new Set(['t\0new']),
  };
  const kicks: Kick[] = [];
  const looks = new LookFacts(data, kicks);
  const git = new GitFacts(
    {
      branches: new Map(),
      trees: new Map(),
      landed: new Map(),
      repos: new Map([
        ['/fresh', { repo: 'a/b', answered: true, fresh: true }],
        ['/stale', { repo: 'a/b', answered: true, fresh: false }],
      ]),
    },
    kicks,
  );
  for (let round = 0; round < 3; round += 1) {
    looks.tipOf('/a', 'HEAD');
    looks.aheadFor(found('/a'), 'x');
    looks.movedPast('/a', 't', 'new', 'main');
    await git.repoOf('/fresh');
  }
  assert.equal(kicks.length, 0, 'a fresh board kicks nothing, however many reads');

  looks.tipOf('/b', 'HEAD');
  looks.aheadFor(found('/b'), 'x');
  looks.movedPast('/b', 'u', 'new', 'main');
  await git.repoOf('/stale');
  assert.deepEqual(
    kicks.map((kick) => kick.call),
    ['tipOf', 'aheadFor', 'movedPast', 'repoOf'],
  );
  looks.tipOf('/never', 'HEAD');
  assert.equal(kicks.length, 5, 'a key never looked at is not fresh');
});

test('a fresh answered pair still kicks when it changes the branch’s last answer, and not when it equals it', () => {
  const data = emptySnapshot();
  data.moves.set('t\0old', true);
  data.fresh.moves.add('t\0old');
  data.lastMoved.set('t', false);
  const kicks: Kick[] = [];
  const looks = new LookFacts(data, kicks);
  looks.movedPast('/a', 't', 'old', 'main');
  assert.equal(kicks.length, 1, 'the live call would keep this answer as the last one');
  looks.movedPast('/a', 't', 'old', 'main');
  assert.equal(kicks.length, 1, 'the in-build last answer now equals it');
});

const hostOf = (calls: string[]): LooksHost =>
  ({
    home: tmp('kicks-when-due'),
    options: {
      tipOf: async (repo: string, ref: string) => {
        calls.push(`tip ${repo} ${ref}`);
        return { tip: 'abc', killed: false };
      },
      aheadOf: async (checkout: string, branch: string) => {
        calls.push(`ahead ${checkout} ${branch}`);
        return 2;
      },
      movedPast: async (_checkout: string, told: string) => {
        calls.push(`moved ${told}`);
        return told === 'failing' ? null : false;
      },
      repoOf: async (cwd: string) => {
        calls.push(`repo ${cwd}`);
        return 'acme/widgets';
      },
    },
    invalidate: () => undefined,
    invalidateSoft: () => undefined,
  }) as unknown as LooksHost;

test('two rounds on an unchanged board: looks kicks drop to 0, then only the due ones return after each window', async (testContext) => {
  let now = 1_000_000;
  testContext.mock.method(Date, 'now', () => now);
  const calls: string[] = [];
  const kept = new KeptLooks(hostOf(calls));
  const targets = {
    review: {} as unknown as PrWatcher,
    looks: kept,
    scanner: { kick: () => undefined } as unknown as Pick<WorktreeScanner, 'kick'>,
  };
  // one build's reads of the board: 3 tips, 2 aheads, 2 moved-past pairs (one failing), 2 repos
  const round = async (): Promise<Kick[]> => {
    const kicks: Kick[] = [];
    const looks = new LookFacts(kept.snapshot(), kicks);
    const git = new GitFacts(kept.gitSnapshot(), kicks);
    for (const repo of ['/a', '/b', '/c']) {
      looks.tipOf(repo, 'HEAD');
    }
    looks.aheadFor(found('/a'), 'x');
    looks.aheadFor(found('/b'), 'x');
    looks.movedPast('/a', 'ok', 'new', 'main');
    looks.movedPast('/a', 'failing', 'new', 'main');
    await git.repoOf('/a');
    await git.repoOf('/b');
    // a cold folder is a miss the Board answers (fill) before the next build; its repo look is the one stubbed here
    await Promise.all(git.misses.map((miss) => kept.lookups.repoOf(miss.args[0] as string)));
    await applyKicks(kicks, targets);
    await kept.idle();
    return kicks;
  };
  const first = await round();
  assert.ok(
    first.filter((kick) => kick.on === 'looks').length >= 7,
    'the cold round kicks every read of the looks',
  );

  now += 1000;
  const second = await round();
  // only the failing move (null, due again after BRANCH_CACHE_MS) is not settled, and it is not yet due: nothing kicks
  assert.deepEqual(
    second.filter((kick) => kick.on === 'looks').map((kick) => kick.call),
    [],
    'an unchanged board kicks no look the next round',
  );

  now += TIP_MS;
  const afterTip = await round();
  assert.deepEqual(
    [...new Set(afterTip.map((kick) => kick.call))],
    ['tipOf'],
    'past the tip window only the tips come back (the failing move waits out its own window)',
  );

  now += AHEAD_MS;
  const afterAhead = await round();
  assert.ok(
    afterAhead.some((kick) => kick.call === 'aheadFor'),
    'the aheads are due after AHEAD_MS',
  );

  now += REPO_LOOK_MS;
  const afterRepo = await round();
  assert.ok(
    afterRepo.some((kick) => kick.call === 'repoOf'),
    'the repos are due after REPO_LOOK_MS',
  );
});

test('a review kick made twice in one build starts once; two with different heads start twice', async () => {
  const started: string[] = [];
  const review = {
    kickInfo: (repo: string, number: number) => started.push(`info ${repo} ${number}`),
    kickBranch: (...args: unknown[]) => started.push(`branch ${JSON.stringify(args.slice(1))}`),
  } as unknown as PrWatcher;
  const targets = {
    review,
    looks: { track: () => undefined, lookups: {} } as unknown as KeptLooks,
    scanner: { kick: () => undefined } as unknown as Pick<WorktreeScanner, 'kick'>,
  };
  const kicks: Kick[] = [
    { on: 'review', call: 'kickInfo', args: ['a/b', 1, 5] },
    { on: 'review', call: 'kickInfo', args: ['a/b', 1, 5] },
    { on: 'review', call: 'kickBranch', args: ['a/b', 'x', '/c', 5, ['h1']] },
    { on: 'review', call: 'kickBranch', args: ['a/b', 'x', '/c', 5, ['h2']] },
    { on: 'review', call: 'kickBranch', args: ['a/b', 'x', '/c', 5, ['h2']] },
  ];
  await applyKicks(kicks, targets);
  assert.equal(started.length, 3);
});

test('a clock that went back makes a kept repo look due again, not fresh', async (testContext) => {
  let now = 1_000_000;
  testContext.mock.method(Date, 'now', () => now);
  const kept = new KeptLooks(hostOf([]));
  await kept.lookups.repoOf('/a');
  assert.ok(kept.gitSnapshot().repos.get('/a')?.fresh, 'fresh right after the look');
  now -= 5000;
  assert.ok(!kept.gitSnapshot().repos.get('/a')?.fresh, 'due again once the clock went back');
});
