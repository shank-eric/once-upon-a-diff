import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  carriedApproval,
  carriedFrom,
  isCarriableByFixer,
  isRebaseCarriable,
} from '../src/story-carried.ts';
import {
  handMarkedAt,
  isAutoMark,
  isLapsed,
  isReviewedStory,
  lapsedApproval,
  namesHead,
  stillAt,
  type Approval,
} from '../src/story-state.ts';

const now = Date.parse('2026-11-10T12:00:00Z');
const GIVEN = '2026-11-09T12:00:00Z';
const FIRST = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const TIP = 'c'.repeat(40);
const approval = (over: Partial<Approval> = {}): Approval => ({
  at: GIVEN,
  head_oid: FIRST,
  base_oid: BASE,
  ...over,
});
const pr = (maker: string | null, when: string | null = GIVEN) =>
  ({ number: 7, reviewed_at: when, reviewed_by: maker }) as Parameters<typeof isReviewedStory>[0];
const local = (maker: string | null, when: string | null = GIVEN) =>
  ({ reviewed_at: when, reviewed_by: maker }) as Parameters<typeof isReviewedStory>[0];

test('isAutoMark: a check made the pr and delivered marks, nothing else does', () => {
  assert.deepEqual(
    (['pr', 'delivered', 'manual', 'review', 'all viewed', 'approved', null] as const).map(
      (maker) => isAutoMark(maker),
    ),
    [true, true, false, false, false, false, false],
  );
});

test('isReviewedStory: a PR story by any mark, a local story only by a check', () => {
  for (const maker of ['manual', 'review', 'all viewed', 'pr', 'delivered']) {
    assert.equal(isReviewedStory(pr(maker)), true, `PR story, ${maker}`);
  }
  assert.equal(isReviewedStory(pr(null, null)), false);
  assert.equal(isReviewedStory(local('pr')), true);
  assert.equal(isReviewedStory(local('delivered')), true);
  for (const maker of ['manual', 'review', 'all viewed', 'approved']) {
    assert.equal(isReviewedStory(local(maker)), false, `local story, ${maker}`);
  }
  assert.equal(isReviewedStory(local('pr', null)), false);
});

test('handMarkedAt: your hand mark on a PR story is your activity; a check’s and a local story’s are not', () => {
  assert.equal(handMarkedAt(pr('manual'), false), Date.parse(GIVEN));
  assert.equal(handMarkedAt(pr('pr'), false), null);
  assert.equal(handMarkedAt(local('manual'), true), null);
  assert.equal(handMarkedAt(undefined, false), null);
});

test('namesHead: the commit approved, or the one a carried approval was first given for', () => {
  assert.equal(namesHead(approval(), FIRST), true);
  assert.equal(namesHead(approval(), TIP), false);
  const carried = approval({ head_oid: TIP, carried: { from: FIRST, at: GIVEN, run: 'x' } });
  assert.equal(namesHead(carried, FIRST), true);
  assert.equal(namesHead(carried, TIP), true);
  assert.equal(namesHead(carried, BASE), false);
});

test('lapsed: lapsedApproval keeps the approval, marks it and keeps what changed; stillAt reads it', () => {
  const lapse = { at: GIVEN, tip: TIP, changes: [] };
  const lapsed = lapsedApproval(approval(), lapse);
  assert.deepEqual(lapsed, { ...approval(), lapsed: true, lapse });
  assert.deepEqual(lapsedApproval(approval()), { ...approval(), lapsed: true });
  assert.equal(isLapsed(lapsed), true);
  assert.equal(isLapsed(approval()), false);
  assert.equal(isLapsed(null), false);
  assert.equal(stillAt(approval(), approval()), true);
  assert.equal(stillAt(lapsed, approval()), false);
  assert.equal(stillAt(approval({ head_oid: TIP }), approval()), false);
  assert.equal(stillAt(null, approval()), false);
});

test('isRebaseCarriable: a fresh approval with a base carries; none, a lapsed one, one with no base and a stale one do not', () => {
  assert.equal(isRebaseCarriable(approval(), now), true);
  assert.equal(isRebaseCarriable(null, now), false);
  assert.equal(isRebaseCarriable(approval({ lapsed: true }), now), false);
  assert.equal(isRebaseCarriable(approval({ base_oid: null }), now), false);
  assert.equal(isRebaseCarriable(approval({ at: '2020-01-01T00:00:00Z' }), now), false);
});

test('isCarriableByFixer: fresh, lapsed or not (the fixer’s commit may carry what the background check let go)', () => {
  assert.equal(isCarriableByFixer(approval(), now), true);
  assert.equal(isCarriableByFixer(approval({ lapsed: true }), now), true);
  assert.equal(isCarriableByFixer(approval({ base_oid: null }), now), true);
  assert.equal(isCarriableByFixer(approval({ at: '2020-01-01T00:00:00Z' }), now), false);
  assert.equal(isCarriableByFixer(null, now), false);
});

test('carriedApproval: moves to the tip, keeps its time, drops the lapse and says where it came from, through every carry', () => {
  const lapsed = approval({ lapsed: true, lapse: { at: GIVEN, tip: TIP, changes: [] } });
  const first = carriedApproval(lapsed, {
    tip: TIP,
    base: BASE,
    run: 'fix-1',
    now,
  });
  assert.deepEqual(first, {
    at: GIVEN,
    head_oid: TIP,
    base_oid: BASE,
    carried: { from: FIRST, at: new Date(now).toISOString(), run: 'fix-1' },
  });
  const second = carriedApproval(first, { tip: BASE, base: null, run: '', now, via: 'rebase' });
  assert.equal(second.carried?.from, FIRST, 'from stays the commit it was first given for');
  assert.equal(second.carried?.via, 'rebase');
  assert.equal(
    carriedApproval(first, { tip: BASE, base: null, run: '', now, via: 'manual' }).carried?.via,
    'manual',
  );
  assert.equal(second.at, GIVEN);
  assert.equal(carriedFrom(second), FIRST);
  assert.equal(carriedFrom(approval()), FIRST);
});
