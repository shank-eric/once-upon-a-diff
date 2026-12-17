/** A scanner head older than the commit a story was told over is stale, not a move: the rule reads the branch's current tip. */
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import type { WorktreeFacts } from '../src/worktrees/worktrees.ts';
import { movedCards } from '../src/stages/moved.ts';
import { readyFactsFor } from '../src/stages/ready-facts.ts';
import { pendingReview } from '../src/pending-review.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';

const STALE = 'a'.repeat(40);
const TOLD = 'b'.repeat(40);
const LATER = 'c'.repeat(40);
const tree = {
  repo: 'acme/widgets',
  branch: 'feat/x',
  head: STALE,
  path: '/wt/x',
  defaultBranch: 'main',
  merged: false,
  superseded: false,
  unpushed: 1,
} as WorktreeFacts;
const card = {
  kind: 'work',
  repo: 'acme/widgets',
  branch: 'feat/x',
  pr: null,
  story: { id: 's1', kind: 'local', reviewed: false, approved_at: null, unread_answers: 0 },
} as unknown as BoardCard;

const differs = (asked: string[][]) => (_checkout: string, told: string, tip: string) => {
  asked.push([told, tip]);
  return told !== tip;
};
const tipsAre =
  (tip: string | null, asked: string[] = []) =>
  (checkout: string, ref: string) => {
    asked.push(ref);
    return checkout === '/wt/x' && ref === 'refs/heads/feat/x' ? tip : null;
  };

test('movedCards: a scanner head older than the told commit (an amend too) is not a move; a later commit is', () => {
  const asked: string[][] = [];
  const run = (tip: string | null) =>
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [tree],
      tipOf: tipsAre(tip),
      movedPast: differs(asked),
    });
  assert.equal(run(TOLD).size, 0, 'the branch is at the told commit');
  assert.equal(run(null).size, 0, 'no tip answer yet: the card stays');
  assert.deepEqual(asked, []);
  assert.equal(run(LATER).get(card)?.tip, LATER, 'the real tip, not the scanner head');
  assert.deepEqual(asked, [[TOLD, LATER]]);
});

test('a scanner head equal to the commit is not moved in any of the three rules, and asks for no tip', () => {
  const atTold = { ...tree, head: TOLD } as WorktreeFacts;
  const asked: string[] = [];
  const looks = { tipOf: tipsAre(LATER, asked), movedPast: differs([]) };
  const review = {
    branchPr: () => null,
    kickInfo: () => {},
    info: () => null,
  } as unknown as PrWatcher;
  const agent = {
    state: 'done' as const,
    kind: 'author' as const,
    repo: 'acme/widgets',
    branch: 'feat/x',
    result: { commit: TOLD, branch: 'feat/x' },
    started: new Date(0),
    ended: new Date(1000),
    lastEvent: new Date(1000),
  };
  const cards = movedCards({
    cards: [card],
    toldHeads: new Map([['s1', TOLD]]),
    trees: [atTold],
    ...looks,
  });
  const facts = readyFactsFor(
    review,
    { repo: 'acme/widgets', branch: 'feat/x', reviewed: { commit: TOLD, ...looks } },
    [atTold],
    0,
  );
  const pending = pendingReview({
    agent,
    trees: [atTold],
    branchPr: () => null,
    nowMs: 2000,
    moved: { ...looks, carried: () => false },
  });
  assert.equal(cards.size, 0);
  assert.equal(facts.working, undefined);
  assert.equal(pending?.working, false);
  assert.deepEqual(asked, [], 'the card has not moved: no lookup');
});

test('a tip is asked by the branch ref, so a tag of the same name cannot answer', () => {
  const asked: string[] = [];
  movedCards({
    cards: [card],
    toldHeads: new Map([['s1', TOLD]]),
    trees: [tree],
    tipOf: tipsAre(LATER, asked),
    movedPast: differs([]),
  });
  assert.deepEqual(asked, ['refs/heads/feat/x']);
});

test('readyFactsFor: a stale scanner head does not make a reviewed commit working, a later commit does', () => {
  const review = {
    branchPr: () => null,
    kickInfo: () => {},
    info: () => null,
  } as unknown as PrWatcher;
  const branch = { repo: 'acme/widgets', branch: 'feat/x' };
  const run = (tip: string | null) =>
    readyFactsFor(
      review,
      { ...branch, reviewed: { commit: TOLD, tipOf: tipsAre(tip), movedPast: differs([]) } },
      [tree],
      0,
    );
  assert.deepEqual(run(TOLD), { pr: 'none', pushed: false });
  assert.deepEqual(run(null), { pr: 'none', pushed: false });
  assert.deepEqual(run(LATER), {
    pr: 'none',
    pushed: false,
    working: true,
    moved: { tip: LATER, path: '/wt/x' },
  });
});

test('pendingReview: a stale scanner head keeps the finished commit pending; a later commit is working with the real tip', () => {
  const agent = {
    state: 'done' as const,
    kind: 'author' as const,
    repo: 'acme/widgets',
    branch: 'feat/x',
    result: { commit: TOLD, branch: 'feat/x' },
    started: new Date(0),
    ended: new Date(1000),
    lastEvent: new Date(1000),
  };
  const run = (tip: string | null) =>
    pendingReview({
      agent,
      trees: [tree],
      branchPr: () => null,
      nowMs: 2000,
      moved: { tipOf: tipsAre(tip), movedPast: differs([]), carried: () => false },
    });
  assert.deepEqual(run(TOLD), {
    pushed: false,
    pr: 'none',
    branch: 'feat/x',
    path: '/wt/x',
    working: false,
    tip: TOLD,
  });
  assert.equal(run(null), null, 'no tip answer yet: not this agent’s to wait on, as before');
  assert.deepEqual(run(LATER), {
    pushed: false,
    pr: 'none',
    branch: 'feat/x',
    path: '/wt/x',
    working: true,
    tip: LATER,
  });
});
