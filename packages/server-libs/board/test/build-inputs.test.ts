import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { markFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { loadInputs } from '../src/stages/inputs.ts';
import { placeAgents } from '../src/stages/agents.ts';
import { worktreeSection } from '../src/stages/worktrees.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { BuildContext } from '../src/stages/types.ts';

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
    lookups: { movedPast: () => null },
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
  const stored = [{ id: 'ic_cccccccccccc', source: 'agent', state: 'open' }] as never;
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
