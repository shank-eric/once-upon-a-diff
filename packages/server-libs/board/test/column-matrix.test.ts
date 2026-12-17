import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { cardRiddenOn } from '@once-upon-a-diff/state/queues/backlog/index';
import { ridingHomeOf } from '../src/stages/homes.ts';
import { columnOf, type ColumnInput } from '../src/columns/index.ts';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isAttached } from '@once-upon-a-diff/state/queues/backlog/cards/state';

/*
 * The matrix of `columnOf` (layer 1: PR x story x ahead) and of where a backlog record sits (layer 2: record x recorded attach).
 * EXPECTED is written by hand, never derived from the code under test. A cell in neither EXPECTED nor IMPOSSIBLE fails, so a
 * new input value forces a decision. A PR closed unmerged is no cell: the merged-PR keeper (landing/merged.ts) drops the card, so it is the 'dropped' record row.
 */

const prOf = (kind: string): PrInfo | null => {
  if (kind === 'none') {
    return null;
  }
  return {
    state: kind === 'merged' ? 'merged' : 'open',
    mine: kind !== 'theirs',
    author: 'someone',
    draft: kind === 'draft',
  } as PrInfo;
};

type Story = NonNullable<ColumnInput['story']>;
const story = (over: Partial<Story>): Story => ({
  reviewed: false,
  manualReviewedAt: null,
  unread: false,
  ...over,
});
// Ldone a local story a check marked done (its PR, or delivered); L local, LA local approved, Lans local with an unread answer, Lland local landed, P a PR story read, Pn a PR story never
// opened, Pu a PR story rebuilt since you read it, Pans a PR story with an unread answer
const STORIES: Record<string, Story | null> = {
  none: null,
  L: story({ local: true }),
  Ldone: story({ local: true, reviewed: true }),
  LA: story({ local: true, approved: true }),
  Lans: story({ local: true, answered: 1 }),
  Lland: story({ local: true, landed: true }),
  LAland: story({ local: true, approved: true, landed: true }),
  P: story({ reviewed: true }),
  Pn: story({}),
  Pu: story({ reviewed: true, unread: true }),
  Pans: story({ reviewed: true, answered: 1 }),
};
const PRS = ['none', 'mine', 'theirs', 'merged'];

const IMPOSSIBLE = new Set<string>([
  // ahead is kept only for your own open PR (stages/card-columns.ts columnInputOf)
  ...Object.keys(STORIES).flatMap((tale) => [
    `none|${tale}|ahead`,
    `theirs|${tale}|ahead`,
    `merged|${tale}|ahead`,
  ]),
  // a card lands (story.landed) only as a local story with no PR (markLandedWorks)
  ...['mine', 'theirs', 'merged'].flatMap((side) =>
    ['Lland', 'LAland'].flatMap((tale) => [`${side}|${tale}|-`, `${side}|${tale}|ahead`]),
  ),
]);

// key: pr|story|ahead, ahead being '-' for no
const EXPECTED: Record<string, string> = {
  'none|none|-': 'idle', // the session lane's; a work card with no story and no PR never exists
  'none|L|-': 'ready',
  'none|Ldone|-': 'idle',
  'none|LA|-': 'ship',
  'none|Lans|-': 'ready',
  'none|Lland|-': 'done',
  'none|LAland|-': 'done',
  'none|P|-': 'idle',
  'none|Pn|-': 'ready',
  'none|Pu|-': 'ready',
  'none|Pans|-': 'ready',

  'mine|none|-': 'pr_open',
  'mine|none|ahead': 'ready',
  'mine|L|-': 'pr_open',
  'mine|L|ahead': 'ready',
  'mine|Ldone|-': 'pr_open',
  'mine|Ldone|ahead': 'ready',
  'mine|LA|-': 'pr_open',
  'mine|LA|ahead': 'ship',
  'mine|Lans|-': 'back',
  'mine|Lans|ahead': 'ready',
  'mine|P|-': 'pr_open',
  'mine|P|ahead': 'ready',
  'mine|Pn|-': 'pr_open',
  'mine|Pn|ahead': 'ready',
  'mine|Pu|-': 'back',
  'mine|Pu|ahead': 'back',
  'mine|Pans|-': 'back',
  'mine|Pans|ahead': 'back',

  'theirs|none|-': 'pr_open',
  'theirs|L|-': 'ready', // someone else's open PR is not where you review your local story (isForeignOpenPr)
  'theirs|Ldone|-': 'pr_open',
  'theirs|LA|-': 'pr_open',
  'theirs|Lans|-': 'ready',
  'theirs|P|-': 'pr_open',
  'theirs|Pn|-': 'pr_open',
  'theirs|Pu|-': 'back',
  'theirs|Pans|-': 'pr_open',

  ...Object.fromEntries(
    Object.keys(STORIES)
      .filter((tale) => !tale.endsWith('land'))
      .map((tale) => [`merged|${tale}|-`, 'done']),
  ),
};

test('every PR x story x ahead cell is decided, once', () => {
  const generated = new Set<string>();
  for (const pr of PRS) {
    for (const tale of Object.keys(STORIES)) {
      for (const ahead of ['-', 'ahead']) {
        generated.add(`${pr}|${tale}|${ahead}`);
      }
    }
  }
  for (const key of generated) {
    assert.ok(key in EXPECTED || IMPOSSIBLE.has(key), `undecided cell ${key}`);
    assert.ok(!(key in EXPECTED && IMPOSSIBLE.has(key)), `${key} is both expected and impossible`);
  }
  for (const key of [...Object.keys(EXPECTED), ...IMPOSSIBLE]) {
    assert.ok(generated.has(key), `${key} is no longer generated`);
  }
});

test('columnOf gives the decided column for every reachable cell', () => {
  for (const [key, column] of Object.entries(EXPECTED)) {
    const [pr, tale, ahead] = key.split('|');
    const input: ColumnInput = {
      sessions: [],
      agents: [],
      pr: prOf(pr),
      story: STORIES[tale],
      ahead: ahead === 'ahead',
    };
    assert.equal(columnOf(input), column, key);
  }
});

const base = (over: Partial<ColumnInput>): ColumnInput => ({
  sessions: [],
  agents: [],
  pr: prOf('mine'),
  story: STORIES.LA,
  ahead: true,
  ...over,
});

test('decision 1: a reviewer ask on your own PR beats Ready to ship', () => {
  assert.equal(columnOf(base({})), 'ship');
  const asked = { ...prOf('mine')!, review_requested: true };
  assert.equal(columnOf(base({ pr: asked })), 'back');
  const wrote = {
    ...prOf('mine')!,
    others_at: '2026-11-24T12:00:00Z',
    viewer_at: '2026-11-24T11:00:00Z',
  };
  assert.equal(columnOf(base({ pr: wrote })), 'back');
  const older = { ...wrote, others_at: '2026-11-24T10:00:00Z' };
  assert.equal(columnOf(base({ pr: older })), 'ship');
});

test("decision 2: a hand mark is nothing on a local story, a check's mark takes it out of Ready; a PR story keeps its own", () => {
  assert.equal(columnOf(base({ pr: null, ahead: false, story: STORIES.Ldone })), 'idle');
  for (const reviewed of [false]) {
    assert.equal(
      columnOf(base({ pr: null, ahead: false, story: story({ local: true, reviewed }) })),
      'ready',
    );
    assert.equal(
      columnOf(
        base({ pr: null, ahead: false, story: story({ local: true, reviewed, unread: true }) }),
      ),
      'ready',
    );
    assert.equal(
      columnOf(
        base({
          pr: null,
          ahead: false,
          story: story({ local: true, reviewed }),
          agents: [{ status: 'x', state: 'done', review: true }] as never,
        }),
      ),
      'ready',
    );
  }
  assert.equal(columnOf(base({ pr: null, ahead: false, story: STORIES.P })), 'idle');
});

test('decision 3: a merged PR is Done whatever runs on it, and a failed agent does not change that', () => {
  const merged = prOf('merged');
  for (const state of ['running', 'waiting', 'failed']) {
    const agents = [{ status: 'x', state }] as never;
    assert.equal(columnOf(base({ pr: merged, ahead: false, agents })), 'done', state);
  }
  assert.equal(
    columnOf(base({ pr: merged, ahead: false, sessions: [{ status: 'waiting' }] as never })),
    'done',
  );
});

test('active agents and sessions beat every other reachable cell', () => {
  const agents = [{ status: 'x', state: 'running' }] as never;
  for (const [key] of Object.entries(EXPECTED)) {
    const [pr, tale, ahead] = key.split('|');
    if (pr === 'merged') {
      continue;
    }
    const input = {
      sessions: [],
      agents,
      pr: prOf(pr),
      story: STORIES[tale],
      ahead: ahead === 'ahead',
    };
    assert.equal(columnOf(input), 'working', key);
  }
});

test('moved turns Ready into Agent checks; a failed agent is Error before Ship and the story', () => {
  assert.equal(columnOf(base({ pr: null, ahead: false, story: STORIES.L, moved: true })), 'checks');
  const failed = [{ status: 'x', state: 'failed' }] as never;
  assert.equal(columnOf(base({ agents: failed })), 'error');
});

// layer 2: where a backlog record sits
type Item = Parameters<typeof cardRiddenOn>[0] &
  Parameters<typeof isAttached>[0] &
  Pick<BacklogItem, 'state' | 'landed_at' | 'someday' | 'reset_at'>;
const ATTACH = { repo: 'acme/widgets', branch: 'feat/x', at: '2026-11-01T00:00:00Z' };
// the record's own marks never read by placement: an on hold, someday, reopened, started or landed card is linked to its work by its
// recorded attach alone
const RECORDS: Record<string, Partial<Item & { hold: boolean }>> = {
  open: {},
  someday: { someday: true },
  hold: { hold: true },
  reopened: { reset_at: '2026-11-20T00:00:00Z' },
  started: { state: 'started' },
  landed: { landed_at: '2026-11-20T00:00:00Z' },
  'landed+someday': { landed_at: '2026-11-20T00:00:00Z', someday: true },
};
const PR_KINDS = ['none', 'ready', 'draft', 'merged'];

test('a record rides on the card its attach names, whatever its state or the PR; with no attach it sits alone', () => {
  for (const record of Object.keys(RECORDS)) {
    for (const pr of PR_KINDS) {
      const item: Item = {
        state: 'open',
        landed_at: null,
        someday: false,
        reset_at: null,
        pr: pr === 'none' ? null : 7,
        attached: ATTACH,
        ...RECORDS[record],
      };
      const card = {
        kind: 'work',
        repo: 'acme/widgets',
        branch: 'feat/x',
        agents: [],
        pr:
          pr === 'none'
            ? null
            : { number: 7, state: pr === 'merged' ? 'merged' : 'open', draft: pr === 'draft' },
      } as never as Parameters<typeof cardRiddenOn>[1][0];
      assert.equal(cardRiddenOn(item, [card]), card, `${record}|${pr} attached`);
      const loose = { ...item, attached: null };
      assert.equal(isAttached(loose), false, `${record}|${pr} not attached`);
      assert.equal(cardRiddenOn(loose, [card]), undefined, `${record}|${pr} not attached`);
    }
  }
});

test('the live board: an attached card rides its work card, a card with no attach does not, and a hold changes neither', () => {
  const work = {
    kind: 'work',
    repo: 'acme/widgets',
    branch: 'feat/x',
    agents: [],
    pr: { number: 7, state: 'open', draft: true },
  } as never as Parameters<typeof cardRiddenOn>[1][0];
  const item = {
    id: 'bl_1',
    state: 'open',
    branch: 'feat/x',
    repo: 'acme/widgets',
    landed_at: null,
    pr: 7,
    someday: false,
    reset_at: null,
    attached: ATTACH,
  } as never as Parameters<typeof ridingHomeOf>[0];
  assert.equal(ridingHomeOf(item, [work]), work);
  const held = { ...item, hold: true } as typeof item;
  assert.equal(ridingHomeOf(held, [work]), work);
  const moved = { ...item, pr: null, branch: 'feat/other' } as typeof item;
  assert.equal(
    ridingHomeOf(moved, [work]),
    work,
    'an item.branch that differs from the attach never wins',
  );
  const loose = { ...item, attached: null } as typeof item;
  assert.equal(ridingHomeOf(loose, [work]), undefined);
});
