import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import {
  cardOnlyInvariantProblems,
  closedCardRunProblems,
  landedOpenProblems,
  prWithoutBranchProblems,
  sharedBranchProblems,
  sharedPrProblems,
  sharedStoryProblems,
  storyCardProblems,
} from '../src/queues/backlog/invariants.ts';
import { setRepoAliases } from '@once-upon-a-diff/terms/ids';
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
  pr: null as number | null,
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

const story = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  kind: 'local' as 'local' | 'github',
  card: null as string | null,
  repo: 'acme/widgets' as string | null,
  number: null as number | null,
  ...more,
});

test('(e) a story that names no card, or an open card whose slot is not this story, is reported', () => {
  const cards = [card('a', { story: 's-a' }), card('b', { story: 's-b' })];
  assert.deepEqual(storyCardProblems([story('s-a', { card: 'a' })], cards, []), []);
  assert.match(
    storyCardProblems([story('s-x', { card: 'gone' })], cards, [])[0]!,
    /s-x.*gone.*not a card/,
  );
  assert.deepEqual(
    storyCardProblems([story('s-x', { card: 'old' })], cards, [card('old')]),
    [],
    'an archived card is a card',
  );
  assert.deepEqual(
    storyCardProblems([story('s-x')], cards, []),
    [],
    'a story with no card is the migration’s',
  );
  assert.deepEqual(
    storyCardProblems([story('s-b', { card: 'a' })], [card('a')], []),
    [],
    'an empty slot is a reopen or the migration’s link, never a disagreement',
  );
  const closedOther = storyCardProblems(
    [story('s-k', { card: 'A' })],
    [card('B', { story: 's-k' })],
    [card('A', { story: 's-else', landed_at: '2026-12-01' })],
  );
  assert.match(closedOther[0]!, /B's story s-k names A/, 'an archived card is looked up too');
  const other = [card('a', { story: 's-other' })];
  assert.equal(
    storyCardProblems(
      [story('s-a', { card: 'a' }), story('s-other', { card: 'z' })],
      [...other, card('z', { story: 's-other' })],
      [],
    ).length,
    1,
  );
});

test('(e) quiet on a correct home: a retold story, a PR story beside its local story, a reused branch, an archived card', () => {
  const retold = [card('a', { story: 's-new' })];
  assert.deepEqual(
    storyCardProblems([story('s-old', { card: 'a' }), story('s-new', { card: 'a' })], retold, []),
    [],
    'the slot owner names the card too',
  );
  assert.deepEqual(
    storyCardProblems(
      [story('s-1', { card: 'a' }), story('prStory', { kind: 'github', card: 'a', number: 7 })],
      [card('a', { story: 's-1', pr: 7 })],
      [],
    ),
    [],
  );
  assert.deepEqual(
    storyCardProblems(
      [story('s-1', { card: 'landed' })],
      [card('landed', { story: 's-1', landed_at: '2026-12-01' }), card('fresh', { story: 's-1' })],
      [],
    ),
    [],
    'a story that names a closed card is history',
  );
  assert.deepEqual(
    storyCardProblems(
      [story('s-1', { card: 'arch' })],
      [],
      [card('arch', { landed_at: '2026-11-01' })],
    ),
    [],
  );
  assert.deepEqual(
    storyCardProblems([story('s-1', { card: 'a' })], [card('a', { story: 'gone' })], []),
    [],
    'a slot story that is not indexed is not judged',
  );
});

test('(e) a PR story’s open card that holds another PR or repo is reported; an empty pr or a closed card is not', () => {
  const prStory = (more: Record<string, unknown> = {}) =>
    story('prStory', { kind: 'github', card: 'a', number: 7, ...more });
  assert.deepEqual(
    storyCardProblems([prStory()], [card('a', { pr: 7, repo: 'ACME/Widgets' })], []),
    [],
  );
  assert.deepEqual(storyCardProblems([prStory()], [card('a')], []), [], 'no pr yet');
  assert.deepEqual(storyCardProblems([prStory()], [card('a', { repo: null })], []), [], 'no repo');
  assert.match(storyCardProblems([prStory()], [card('a', { pr: 8 })], [])[0]!, /prStory.*a.*8/);
  assert.equal(
    storyCardProblems([prStory()], [card('a', { pr: 7, repo: 'acme/gadgets' })], []).length,
    1,
  );
  assert.deepEqual(
    storyCardProblems([prStory()], [card('a', { pr: 8, landed_at: '2026-12-01' })], []),
    [],
  );
});

test('(f) an open card with a pr and no branch is reported; one with a branch, or closed, is not', () => {
  assert.deepEqual(
    prWithoutBranchProblems([card('a', { pr: 7, branch: 'feat/x' }), card('b')]),
    [],
  );
  const found = prWithoutBranchProblems([card('a', { pr: 7 })]);
  assert.equal(found.length, 1);
  assert.match(found[0]!, /a.*7.*no branch/);
  assert.deepEqual(prWithoutBranchProblems([card('a', { pr: 7, state: 'dropped' })]), []);
  assert.deepEqual(
    prWithoutBranchProblems([card('a', { pr: 7, reset_at: '2026-12-02' })]),
    [],
    'a reset card’s branch was put back on purpose',
  );
});

test('(g) two open cards on one PR under aliased repo names are one problem', () => {
  setRepoAliases({ 'shank-eric/larmor': 'naveenvasou/larmor' });
  try {
    const two = [
      card('a', { pr: 7, branch: 'x', repo: 'shank-eric/larmor' }),
      card('b', { pr: 7, branch: 'y', repo: 'naveenvasou/larmor' }),
    ];
    assert.equal(sharedPrProblems(two).length, 1);
  } finally {
    setRepoAliases(null);
  }
});

test('(g) two open cards with one repo and pr are one problem; a closed card, another repo or pr is not', () => {
  const two = [
    card('a', { pr: 7, branch: 'x' }),
    card('b', { pr: 7, branch: 'y', repo: 'ACME/Widgets' }),
  ];
  assert.equal(sharedPrProblems(two).length, 1);
  assert.match(sharedPrProblems(two)[0]!, /a, b.*7/);
  assert.deepEqual(sharedPrProblems([two[0]!, { ...two[1]!, landed_at: '2026-12-01' }]), []);
  assert.deepEqual(sharedPrProblems([two[0]!, { ...two[1]!, repo: 'acme/gadgets' }]), []);
  assert.deepEqual(sharedPrProblems([two[0]!, { ...two[1]!, pr: 8 }]), []);
  assert.deepEqual(cardOnlyInvariantProblems(two), [
    ...sharedBranchProblems(two),
    ...sharedStoryProblems(two),
    ...sharedPrProblems(two),
  ]);
});
