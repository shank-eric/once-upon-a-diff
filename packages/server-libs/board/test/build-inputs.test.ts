import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { markFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardCard, PrInfo } from '@once-upon-a-diff/contracts/types';
import { loadInputs } from '../src/stages/inputs.ts';
import { placeAgents } from '../src/stages/place-agents.ts';
import { worktreeSection } from '../src/stages/worktrees.ts';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { githubStory } from '@once-upon-a-diff/test-kit/stories';
import { branchKey, prKey } from '@once-upon-a-diff/terms/ids';
import { mergedStories } from '@once-upon-a-diff/core/features/review/story-lists';
import {
  applyKicks,
  GitFacts,
  loadStoryRecords,
  LookFacts,
  ReviewFacts,
  ScanFacts,
  type Kick,
} from '../src/facts.ts';
import type { KeptLooks } from '../src/kept-looks.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { BuildContext } from '../src/stages/types.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

const NOW = Date.parse('2026-11-03T15:30:00Z');

test('the stages that took files run on the loaded inputs alone, with the home folder gone', () => {
  const home = tmp('build-inputs-home');
  const marks: string[] = [];
  loadInputs(home, NOW, [], () => marks.push('unread'));
  assert.deepEqual(marks, ['unread'], 'the unread-answers mark fires once, after that read');
  rmSync(home, { recursive: true, force: true });

  const done: LedgerAgent = {
    sid: 'aaaaaaaa',
    name: 'ou-done',
    kind: 'author',
    state: 'done',
    model: null,
    modelName: null,
    task: null,
    started: new Date(NOW - 600000),
    ended: new Date(NOW - 300000),
    outcome: null,
    card: 'ic_cccccccccccc',
    repo: 'acme/widgets',
    branch: 'feat/x',
  };
  const ctx = {
    home,
    now: new Date(NOW),
    nowMs: NOW,
    settings: { finishedWaitMinutes: 30, doneHours: 4 },
    facts: { looks: { movedPast: () => null } },
  } as unknown as BuildContext;
  const target = {
    id: 'c',
    kind: 'work',
    repo: 'acme/widgets',
    branch: 'feat/x',
    pr: { number: 7 },
    sessions: [],
    agents: [],
  } as unknown as BoardCard;
  const stored = [
    {
      id: 'ic_cccccccccccc',
      source: 'agent',
      state: 'open',
      attached: { repo: 'acme/widgets', branch: 'feat/x', at: '' },
    },
  ] as never;
  const nested = () => {
    target.agents = [];
    placeAgents(ctx, [target], { agents: [done], pin: null, stored });
    return target.agents.map((one) => one.name);
  };
  assert.deepEqual(nested(), ['ou-done'], 'not cleared: shown');
  // a Finish written after the build started (inputs loaded) but before this stage is honoured by the same build
  const lateHome = tmp('build-inputs-late-home');
  const lateCtx = { ...ctx, home: lateHome } as unknown as BuildContext;
  loadInputs(lateHome, NOW, []);
  markFinished(lateHome, 'aaaaaaaa:ou-done', NOW - 60000);
  target.agents = [];
  placeAgents(lateCtx, [target], { agents: [done], pin: null, stored });
  assert.deepEqual(
    target.agents.map((one) => one.name),
    [],
    'a finish written mid-build clears the card in that build',
  );

  const kicked: string[] = [];
  const scanner = {
    kick: (seeds: string[]) => kicked.push(...seeds),
    read: () => ({ items: [], scanning: false, finished: NOW, prunable: [] }),
  } as unknown as WorktreeScanner;
  worktreeSection({
    scanner,
    seenCheckouts: ['/seen/one'],
    review: {} as PrWatcher,
    cards: [],
    live: [],
    sessionViews: new Map(),
    agents: [],
    keepBranches: [],
    nowMs: NOW,
  });
  assert.deepEqual(kicked, ['/seen/one'], 'the seen checkouts come from the inputs');
});

test('the stories a build reads come from the records loaded before it, with the story folder gone', () => {
  const home = tmp('facts-stories');
  const store = new StoryStore({ home });
  githubStory(path.join(home, 'acme-widgets-7'));
  indexStory(home, 'acme-widgets-7', path.join(home, 'acme-widgets-7'));
  store.writeState('acme-widgets-7', 'merged.json', {
    at: new Date(NOW - 60000).toISOString(),
    why: 'merged',
    merged_at: new Date(NOW - 60000).toISOString(),
  });
  const records = loadStoryRecords(store);
  rmSync(home, { recursive: true, force: true });
  assert.equal(records.list().length, 1, 'listed once, up front');
  const merged = mergedStories(records, { hours: 4, now: NOW });
  assert.deepEqual(
    merged.map((one) => one.number),
    [7],
    'merged.json was read up front',
  );
  assert.equal(records.readState('acme-widgets-7', 'review.json', 'fallback'), 'fallback');
});

test('review answers and kept git answers are read from copies; what a live read would have started is kicked after the build', async () => {
  const kicks: Kick[] = [];
  const info = { number: 7, state: 'open' } as unknown as PrInfo;
  const review = new ReviewFacts(
    {
      infos: new Map([[prKey('Acme/Widgets', 7), { at: 5, info }]]),
      branches: new Map([[branchKey('acme/widgets', 'feat/x'), { answeredAt: 9, pr: null }]]),
      requested: [],
    },
    kicks,
  );
  assert.equal(review.info('acme/widgets', 7), info);
  assert.equal(review.infoAt('acme/widgets', 7), 5);
  assert.equal(review.branchPr('acme/widgets', 'feat/x'), null, 'answered: no PR');
  assert.equal(review.branchPr('acme/widgets', 'other'), undefined, 'never answered');
  assert.equal(review.branchAt('acme/widgets', 'feat/x'), 9);
  review.kickInfo('acme/widgets', 8, NOW);
  const looks = new LookFacts(
    {
      aheads: new Map([['/wt\0feat/x', 2]]),
      diverged: new Set(),
      moves: new Map([['a\0b', true]]),
      lastMoved: new Map([['c', false]]),
      tips: new Map([['/wt\0HEAD', 'abc']]),
      fresh: { tips: new Set(), aheads: new Set(), moves: new Set() },
    },
    kicks,
  );
  assert.equal(looks.tipOf('/wt', 'HEAD'), 'abc');
  assert.deepEqual(looks.aheadFor({ story: null, checkout: '/wt' }, 'feat/x'), {
    count: 2,
    story: null,
  });
  assert.equal(looks.movedPast('/wt', 'a', 'b', 'main'), true);
  assert.equal(looks.movedPast('/wt', 'c', 'd', 'main'), false, "the last tip's answer stands");
  assert.equal(looks.movedPast('/wt', 'e', 'f', 'main'), null);

  const done: string[] = [];
  const watcher = {
    kickInfo: (...args: unknown[]) => done.push(`review kickInfo ${args.join(',')}`),
  } as unknown as PrWatcher;
  const kept = {
    lookups: {
      tipOf: (...args: unknown[]) => done.push(`tipOf ${args.join(',')}`),
      aheadFor: (...args: unknown[]) => done.push(`aheadFor ${args.length}`),
      movedPast: (...args: unknown[]) => done.push(`movedPast ${args.join(',')}`),
    },
  } as unknown as KeptLooks;
  const git = new GitFacts(
    {
      branches: new Map([['/a', { at: NOW, branch: 'feat/x' }]]),
      trees: new Map([['/a', { at: NOW - 60000, list: [] }]]),
      landed: new Map(),
      repos: new Map([['/a', { repo: 'acme/widgets', answered: false, fresh: false }]]),
    },
    kicks,
  );
  assert.equal(await git.branchOf('/a', NOW), 'feat/x', 'a fresh kept branch');
  assert.equal(await git.branchOf('/b', NOW), null, 'no answer yet');
  assert.deepEqual(await git.worktreesOf('/a', NOW), [], 'a stale list stands');
  assert.equal(await git.repoOf('/a'), 'acme/widgets');
  assert.equal(git.repoAnswered('/a'), false);
  assert.equal(git.repoAnswered('/b'), false);
  assert.deepEqual(
    git.misses.map((miss) => `${miss.call} ${miss.args[0]}`),
    ['branchOf /b'],
    'a cold question is a miss for the Board to fill, not a wait',
  );
  const scanKicks: string[] = [];
  const scanned = new ScanFacts({ finished: 1, scanning: false, items: [], prunable: [] }, kicks);
  scanned.kick(['/seed']);
  assert.equal(scanned.read().finished, 1);
  const kicked = {
    kick: (seeds: string[]) => scanKicks.push(...seeds),
  } as unknown as WorktreeScanner;
  const asked: string[] = [];
  const tracked: unknown[] = [];
  const keptMore = {
    track: (look: unknown) => tracked.push(look),
    lookups: {
      ...kept.lookups,
      branchOf: (...args: unknown[]) => asked.push(`branchOf ${args[0]}`),
      worktreesOf: (...args: unknown[]) => asked.push(`worktreesOf ${args[0]}`),
      repoOf: (...args: unknown[]) => asked.push(`repoOf ${args[0]}`),
    },
  } as unknown as KeptLooks;
  await applyKicks(kicks, { review: watcher, looks: keptMore, scanner: kicked });
  assert.deepEqual(scanKicks, ['/seed'], 'the scan is started after the build');
  assert.ok(
    tracked.length >= asked.length && asked.length > 0,
    'each replayed look is tracked, so idle() waits for it',
  );
  assert.deepEqual(
    asked,
    ['worktreesOf /a', 'repoOf /a'],
    'stale and repo looks are started after',
  );
  assert.deepEqual(done, [
    `review kickInfo acme/widgets,8,${NOW}`,
    'tipOf /wt,HEAD',
    'aheadFor 2',
    'movedPast /wt,a,b,main',
    'movedPast /wt,c,d,main',
    'movedPast /wt,e,f,main',
  ]);
});

test('no stage reaches the Board’s live state: reads go through ctx.facts', () => {
  const dir = path.join(import.meta.dirname, '..', 'src', 'stages');
  for (const file of readdirSync(dir)) {
    const source = readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(source, /ctx\.(review|lookups|stories|git)\b/, file);
    // the scanner, the live session sources and their trackers are read before the build (sessions/session-sources.ts)
    assert.doesNotMatch(source, /\bstate\.(scanner|blank|titles)\b|new WorktreeScanner/, file);
    assert.doesNotMatch(
      source,
      /\b(liveRegistry|voiceState|pickSource|readStatusLines)\(|\bvoiceLines\(|\.(isBlank|titleOf)\(/,
      file,
    );
  }
});
