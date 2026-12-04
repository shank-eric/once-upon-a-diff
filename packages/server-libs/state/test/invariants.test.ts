import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import {
  cardOnlyInvariantProblems,
  closedCardRunProblems,
  landedOpenProblems,
  sharedBranchProblems,
  sharedStoryProblems,
} from '../src/queues/backlog/invariants.ts';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { readAgents } from '../src/records/agents/read.ts';
import { registerRuns } from './helpers.ts';

const card = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  repo: 'acme/widgets',
  branch: null as string | null,
  story: null as string | null,
  state: 'open' as 'open' | 'started' | 'dropped',
  landed_at: null as string | null,
  ...more,
});

test('(a) a repo’s feature branch with two open cards is one problem; a closed card, another repo or a default branch is not', () => {
  assert.deepEqual(sharedBranchProblems([card('a', { branch: 'feat/x' })]), []);
  const two = [
    card('a', { branch: 'feat/x' }),
    card('b', { branch: 'feat/x', repo: 'ACME/Widgets' }),
  ];
  assert.equal(sharedBranchProblems(two).length, 1);
  assert.match(sharedBranchProblems(two)[0]!, /a, b.*feat\/x/);
  assert.deepEqual(sharedBranchProblems([two[0]!, { ...two[1]!, state: 'dropped' }]), []);
  assert.deepEqual(sharedBranchProblems([two[0]!, { ...two[1]!, landed_at: '2026-12-01' }]), []);
  assert.deepEqual(sharedBranchProblems([two[0]!, { ...two[1]!, repo: 'acme/gadgets' }]), []);
  for (const name of ['main', 'master', 'develop', 'trunk']) {
    assert.equal(isFeatureBranch(name), false);
    assert.deepEqual(
      sharedBranchProblems([card('a', { branch: name }), card('b', { branch: name })]),
      [],
    );
  }
  assert.deepEqual(sharedBranchProblems([card('a'), card('b')]), [], 'no branch, no pair');
});

test('(b) a story named by two open cards is one problem, whatever their branches', () => {
  const two = [card('a', { story: 's-1', branch: 'x' }), card('b', { story: 's-1', branch: 'y' })];
  assert.equal(sharedStoryProblems(two).length, 1);
  assert.match(sharedStoryProblems(two)[0]!, /a, b.*s-1/);
  assert.deepEqual(sharedStoryProblems([two[0]!, { ...two[1]!, state: 'dropped' }]), []);
  assert.deepEqual(sharedStoryProblems([two[0]!, { ...two[1]!, story: 's-2' }]), []);
});

test('the keeper’s two are (a) and (b)', () => {
  const items = [
    card('a', { story: 's-1', branch: 'x' }),
    card('b', { story: 's-1', branch: 'x' }),
  ];
  assert.deepEqual(cardOnlyInvariantProblems(items), [
    ...sharedBranchProblems(items),
    ...sharedStoryProblems(items),
  ]);
});

test('(c) an open card with a tip the default branch has is reported; a closed one, or no such tip, is not', () => {
  const tips = (owner: { id: string }) =>
    owner.id === 'a' ? ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'] : [];
  const inDefault = (_: unknown, sha: string) => sha.startsWith('b');
  const found = landedOpenProblems([card('a'), card('c')], tips, inDefault);
  assert.equal(found.length, 1);
  assert.match(found[0]!, /^a is open.*bbbbbbbbb/);
  assert.deepEqual(
    landedOpenProblems([card('a', { landed_at: '2026-12-01' })], tips, inDefault),
    [],
  );
  assert.deepEqual(
    landedOpenProblems([card('a')], tips, () => false),
    [],
  );
});

test('(d) an open run of a closed card is reported; a finished run, or an open card’s run, is not', () => {
  const home = tmp('invariants-runs');
  registerRuns(
    home,
    {
      sid: 'eeea873a',
      name: 'live',
      kind: 'author',
      card: 'bl_aaaaaaaa',
      started: '2026-12-01T10:00:00Z',
    },
    {
      sid: 'eeea873b',
      name: 'over',
      kind: 'author',
      card: 'bl_aaaaaaaa',
      started: '2026-12-01T10:00:00Z',
      now: { state: 'done', at: '2026-12-01T11:00:00Z' },
    },
    {
      sid: 'eeea873c',
      name: 'fine',
      kind: 'author',
      card: 'bl_bbbbbbbb',
      started: '2026-12-01T10:00:00Z',
    },
  );
  const { agents } = readAgents(home);
  const items = [card('bl_aaaaaaaa', { state: 'dropped' }), card('bl_bbbbbbbb')];
  const found = closedCardRunProblems(items, agents);
  assert.equal(found.length, 1);
  assert.match(found[0]!, /live is running on closed card bl_aaaaaaaa/);
  assert.deepEqual(closedCardRunProblems([card('bl_aaaaaaaa'), card('bl_bbbbbbbb')], agents), []);
});
