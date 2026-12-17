import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { WorktreeFacts } from '../src/worktrees/worktrees.ts';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { readBoardLooks } from '@once-upon-a-diff/adapters/stores/board-looks';
import { Board, noPrWatcher } from '../src/index.ts';
import { columnOf, type ColumnInput } from '../src/columns/index.ts';
import { movedCards } from '../src/stages/moved.ts';
import { placeCards } from '../src/stages/cards.ts';
import { cardPhase } from '@once-upon-a-diff/state/queues/backlog/phase';
import { backlogCards } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { readyFactsFor } from '../src/stages/ready-facts.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { Lookups } from '../src/stages/types.ts';
import { homesOf, type Homes } from '../src/stages/homes.ts';

const story = (over: Partial<NonNullable<ColumnInput['story']>> = {}) => ({
  reviewed: false,
  manualReviewedAt: null,
  unread: false,
  local: true,
  ...over,
});
const column = (input: Partial<ColumnInput>) =>
  columnOf({ sessions: [], agents: [], pr: null, story: story(), ...input });

test('columnOf: a would-be Ready card with a moved branch is Agent checks (retell owed); nothing else changes', () => {
  assert.equal(column({}), 'ready');
  assert.equal(column({ moved: true }), 'checks');
  assert.equal(column({ moved: true, story: story({ unread: true }) }), 'checks');
  assert.equal(column({ moved: true, story: story({ answered: 1 }) }), 'checks');
  assert.equal(
    column({ moved: true, agents: [{ status: 'done', state: 'waiting', review: true }] }),
    'checks',
  );
  // approved, landed, reviewed and PR cards are not Ready, so a move does not touch them
  assert.equal(column({ moved: true, story: story({ approved: true }) }), 'ship');
  assert.equal(column({ moved: true, story: story({ landed: true }) }), 'done');
  // a local story a check marked done (reviewed) is not Ready either
  assert.equal(column({ moved: true, story: story({ reviewed: true }) }), 'idle');
  assert.equal(
    column({ moved: true, pr: { state: 'open', mine: true } as ColumnInput['pr'] }),
    'pr_open',
  );
});

const TOLD = 'a'.repeat(40);
const TIP = 'b'.repeat(40);
const tree = {
  repo: 'acme/widgets',
  branch: 'feat/x',
  head: TIP,
  path: '/wt/x',
  defaultBranch: 'main',
} as WorktreeFacts;
const headsOf =
  (trees: WorktreeFacts[]): Lookups['tipOf'] =>
  (checkout, ref) =>
    trees.find((one) => one.path === checkout && `refs/heads/${one.branch}` === ref)?.head ?? null;
const workCard = (over: Partial<BoardCard> = {}) =>
  ({
    kind: 'work',
    repo: 'acme/widgets',
    branch: 'feat/x',
    pr: null,
    story: { id: 's1', kind: 'local', reviewed: false, approved_at: null, unread_answers: 0 },
    ...over,
  }) as unknown as BoardCard;

test('movedCards: a local story card whose worktree tip is not its told commit, and the lookup says moved', () => {
  const asked: string[][] = [];
  const says =
    (answer: boolean | null) =>
    (checkout: string, told: string, tip: string, base: string | null) => {
      asked.push([checkout, told, tip, String(base)]);
      return answer;
    };
  const card = workCard();
  assert.deepEqual(
    [
      ...movedCards({
        cards: [card],
        toldHeads: new Map([['s1', TOLD]]),
        trees: [tree],
        tipOf: headsOf([tree]),
        movedPast: says(true),
      }).keys(),
    ],
    [card],
  );
  assert.deepEqual(asked, [['/wt/x', TOLD, TIP, 'main']]);
  // unknown yet, or no: unchanged
  assert.equal(
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says(null),
    }).size,
    0,
  );
  assert.equal(
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says(false),
    }).size,
    0,
  );
  // the tip is the told commit, no told commit, no scanner fact, another branch: nothing is asked
  asked.length = 0;
  const fresh = [
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TIP]]),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says(true),
    }),
    movedCards({
      cards: [card],
      toldHeads: new Map(),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says(true),
    }),
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [],
      tipOf: headsOf([]),
      movedPast: says(true),
    }),
    movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [{ ...tree, branch: 'other' }],
      tipOf: headsOf([{ ...tree, branch: 'other' }]),
      movedPast: says(true),
    }),
  ];
  assert.deepEqual(
    fresh.map((one) => one.size),
    [0, 0, 0, 0],
  );
  assert.deepEqual(asked, []);
  // a PR, an approval or a landing takes the card out of Ready, so it is not asked about
  const out = [
    workCard({ pr: { number: 3 } as BoardCard['pr'] }),
    workCard({ story: { ...card.story, approved_at: '2026-01-01' } as BoardCard['story'] }),
    workCard({ landed: { at: '2026-01-01' } as BoardCard['landed'] }),
    workCard({ story: { ...card.story, kind: 'pr' } as BoardCard['story'] }),
  ];
  assert.equal(
    movedCards({
      cards: out,
      toldHeads: new Map([['s1', TOLD]]),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says(true),
    }).size,
    0,
  );
  assert.deepEqual(asked, []);
});

const placed = (): BoardCard => workCard({ sessions: [], agents: [] });
const OWN = 'bl_own111111';
const OTHER = 'bl_other22222';
const homeOf = (...cards: BoardCard[]): Homes => homesOf(new Map(cards.map((card) => [OWN, card])));
const fixer = (over: Partial<LedgerAgent> = {}): LedgerAgent => ({
  sid: 'aaaaaaaa',
  name: 'fix-feat-x',
  kind: 'author',
  state: 'done',
  model: null,
  modelName: null,
  task: null,
  started: new Date(NOW - 3600000),
  ended: new Date(NOW - 60000),
  lastEvent: new Date(NOW - 60000),
  outcome: null,
  repo: 'acme/widgets',
  card: OWN,
  result: { commit: TIP, branch: 'feat/x' },
  ...over,
});
const NOW = Date.parse('2026-11-19T15:00:00Z');

test('a story card whose branch moved: "changed outside a run" with Record as fix, until a run covers the tip', () => {
  const told = new Map([['s1', TOLD]]);
  const says = () => true;
  // no run of the branch: outside
  const bare = placed();
  const outside = movedCards({
    cards: [bare],
    toldHeads: told,
    trees: [tree],
    tipOf: headsOf([tree]),
    movedPast: says,
    agents: [],
    homes: homeOf(bare),
    nowMs: NOW,
  });
  assert.equal(outside.get(bare)?.covering, null);
  placeCards([bare], new Map(), outside);
  assert.equal(bare.column, 'checks');
  assert.equal(bare.detail, 'retell owed: changed outside a run');
  assert.deepEqual(bare.outside, {
    sha: TIP,
    branch: 'feat/x',
    repo: 'acme/widgets',
    path: '/wt/x',
  });
  // a finished fixer run whose commit is the tip (what `fixed --sha` records): the fix is recorded, the story needs retelling
  const done = placed();
  const recorded = movedCards({
    cards: [done],
    toldHeads: told,
    trees: [tree],
    tipOf: headsOf([tree]),
    movedPast: says,
    agents: [fixer()],
    homes: homeOf(done),
    nowMs: NOW,
  });
  placeCards([done], new Map(), recorded);
  assert.equal(done.column, 'checks');
  assert.equal(done.detail, 'retell owed: fixed in bbbbbbb, story not retold');
  assert.equal(done.outside, undefined);
  // a run still going accounts for it too, with the plain text
  const going = placed();
  const live = fixer({ state: 'fixing', ended: null, branch: 'feat/x', result: undefined });
  placeCards(
    [going],
    new Map(),
    movedCards({
      cards: [going],
      toldHeads: told,
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says,
      agents: [live],
      homes: homeOf(going),
      nowMs: NOW,
    }),
  );
  // (placed with no agent nested on it, so it reads as owed here; with the run on the card it is Working)
  assert.equal(going.detail, 'retell owed: branch moved past its story');
  assert.equal(going.outside, undefined);
  // a finished run of the card with another commit, or one that is waiting, does not
  const other = placed();
  const unrelated = [
    fixer({ result: { commit: 'c'.repeat(40), branch: 'feat/x' } }),
    fixer({ state: 'waiting', ended: null }),
  ];
  assert.equal(
    movedCards({
      cards: [other],
      toldHeads: told,
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says,
      agents: unrelated,
      homes: homeOf(other),
      nowMs: NOW,
    }).get(other)?.covering,
    null,
  );
  // the same fixer run under another card, or a run with no card, does not cover this card's tip
  for (const stray of [fixer({ card: OTHER }), fixer({ card: undefined })]) {
    const card = placed();
    const strayed = movedCards({
      cards: [card],
      toldHeads: told,
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says,
      agents: [stray],
      homes: homeOf(card),
      nowMs: NOW,
    });
    assert.equal(strayed.get(card)?.covering, null);
    placeCards([card], new Map(), strayed);
    assert.equal(card.detail, 'retell owed: changed outside a run');
  }
  // a card with no recorded stored card has no runs of its own
  const unhomed = placed();
  assert.equal(
    movedCards({
      cards: [unhomed],
      toldHeads: told,
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: says,
      agents: [fixer()],
      nowMs: NOW,
    }).get(unhomed)?.covering,
    null,
  );
});

test('a card with no home yet is judged by the runs of the card whose recorded attach puts it there', () => {
  const told = new Map([['s1', TOLD]]);
  const target = placed();
  const attached = { repo: 'acme/widgets', branch: 'feat/x', at: '' };
  const items = [
    { id: OWN, state: 'started', attached },
    { id: OTHER, state: 'open', attached: null, repo: 'acme/widgets', branch: 'feat/x' },
  ] as unknown as BacklogItem[];
  const moved = (agents: LedgerAgent[], stored = items) =>
    movedCards({
      cards: [target],
      toldHeads: told,
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: () => true,
      agents,
      homes: homesOf(new Map()),
      items: stored,
      nowMs: NOW,
    }).get(target)?.covering;
  assert.equal(moved([fixer()])?.card, OWN, 'its own run covers the tip');
  assert.equal(moved([fixer({ card: OTHER })]), null, 'the unattached card’s run is not its own');
  assert.equal(moved([fixer()], []), null, 'no stored cards given: no run');
});

test('a built backlog card whose branch moved past its run’s commit is Working, outside a run, with its tip', () => {
  const item = {
    id: 'bl_aaaaaa111111',
    state: 'started',
    repo: 'acme/widgets',
    branch: 'feat/x',
    title: 'x',
    note: null,
    added_by: 'cli',
    added_at: '2026-11-19T10:00:00Z',
    started_at: '2026-11-19T11:00:00Z',
    critic_skipped: true,
  } as unknown as BacklogItem;
  const run = fixer({ card: item.id, result: { commit: TOLD, branch: 'feat/x' } });
  const unpushed = { ...tree, unpushed: 1 } as WorktreeFacts;
  const review = {
    branchPr: () => null,
    kickInfo: () => {},
    info: () => null,
  } as unknown as PrWatcher;
  const ready = (head: string) =>
    readyFactsFor(
      review,
      {
        repo: 'acme/widgets',
        branch: 'feat/x',
        reviewed: { commit: run.result?.commit, tipOf: () => head, movedPast: () => true },
      },
      [{ ...unpushed, head }],
      NOW,
    );
  const phase = cardPhase(item, [run], NOW, { ready: ready(TIP), skipsReview: false });
  assert.equal(phase?.column, 'working');
  assert.deepEqual(phase?.outside, { tip: TIP, path: '/wt/x' });
  const [shown] = backlogCards([item], [], NOW, {
    links: new Map(),
    views: new Map(),
    phases: new Map([[item.id, phase ?? null]]),
  });
  assert.deepEqual(shown.outside, {
    sha: TIP,
    branch: 'feat/x',
    repo: 'acme/widgets',
    path: '/wt/x',
  });
  // a fixer run recorded at the tip: no longer working, so no label
  const recorded = fixer({
    card: item.id,
    started: new Date(NOW - 1000),
    result: { commit: TIP, branch: 'feat/x' },
  });
  const after = cardPhase(item, [run, recorded], NOW, {
    ready: readyFactsFor(
      review,
      {
        repo: 'acme/widgets',
        branch: 'feat/x',
        reviewed: { commit: recorded.result?.commit, tipOf: () => TIP, movedPast: () => true },
      },
      [{ ...unpushed, head: TIP }],
      NOW,
    ),
    skipsReview: false,
  });
  assert.equal(after?.column, 'ready');
  assert.equal(after?.outside, undefined);
});

test('readyFactsFor: a reviewed commit the tip has moved past is working, unless a PR is open', () => {
  const review = (answer: unknown) =>
    ({ branchPr: () => answer, kickInfo: () => {}, info: () => null }) as unknown as PrWatcher;
  const branch = { repo: 'acme/widgets', branch: 'feat/x' };
  const reviewed = (moved: boolean | null, commit: string | null = TOLD) => ({
    commit,
    tipOf: headsOf([unpushedTree]),
    movedPast: () => moved,
  });
  const unpushedTree = { ...tree, unpushed: 1 } as WorktreeFacts;
  assert.deepEqual(
    readyFactsFor(review(null), { ...branch, reviewed: reviewed(true) }, [unpushedTree], 0),
    {
      pr: 'none',
      pushed: false,
      working: true,
      moved: { tip: TIP, path: '/wt/x' },
    },
  );
  assert.deepEqual(
    readyFactsFor(review(null), { ...branch, reviewed: reviewed(null) }, [unpushedTree], 0),
    {
      pr: 'none',
      pushed: false,
    },
  );
  assert.deepEqual(
    readyFactsFor(review(null), { ...branch, reviewed: reviewed(true, null) }, [unpushedTree], 0),
    {
      pr: 'none',
      pushed: false,
    },
  );
  assert.deepEqual(
    readyFactsFor(review(null), { ...branch, reviewed: reviewed(true, TIP) }, [unpushedTree], 0),
    { pr: 'none', pushed: false },
    'the tip is the commit',
  );
  assert.equal(
    readyFactsFor(
      review({ number: 1, state: 'open' }),
      { ...branch, reviewed: reviewed(true) },
      [unpushedTree],
      0,
    ).working,
    undefined,
  );
});

test('the board’s movedPast look: asked once per pair of shas, a few at a time, and a true answer drops the snapshot', async () => {
  const home = tmp('moved-home');
  const calls: string[] = [];
  const held: ((moved: boolean | null) => void)[] = [];
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    movedPast: (_repo: string, told: string, tip: string) => {
      calls.push(`${told}>${tip}`);
      return new Promise((resolve) => held.push(resolve));
    },
  });
  const { lookups } = (board as unknown as { looks: { lookups: Lookups } }).looks;
  assert.equal(lookups.movedPast('/wt', 'a1', 'b1', 'main'), null);
  assert.equal(lookups.movedPast('/wt', 'a1', 'b1', 'main'), null, 'in flight: not asked twice');
  assert.deepEqual(calls, ['a1>b1']);
  for (const tip of ['b2', 'b3', 'b4', 'b5']) {
    lookups.movedPast('/wt', 'a1', tip, 'main');
  }
  assert.equal(calls.length, 4, 'a fifth look waits for a free slot');
  held[0](true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    lookups.movedPast('/wt', 'a1', 'b1', 'main'),
    true,
    'answered, and kept for the pair',
  );
  assert.equal(calls.length, 4);
  lookups.movedPast('/wt', 'a1', 'b5', 'main');
  assert.equal(calls.length, 5, 'the freed slot takes it');
  held.forEach((resolve) => resolve(false));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lookups.movedPast('/wt', 'a1', 'b2', 'main'), false);
});

test('the board’s movedPast look: a null answer is asked again after a short wait, not a minute', async (ctx) => {
  const home = tmp('moved-retry-home');
  let calls = 0;
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    movedPast: () => {
      calls += 1;
      return Promise.resolve(calls === 1 ? null : true);
    },
  });
  const { lookups } = (board as unknown as { looks: { lookups: Lookups } }).looks;
  const start = Date.now();
  const now = ctx.mock.method(Date, 'now', () => start);
  assert.equal(lookups.movedPast('/wt', 'a1', 'b1', 'main'), null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lookups.movedPast('/wt', 'a1', 'b1', 'main'), null);
  assert.equal(calls, 1, 'not asked again at once');
  now.mock.mockImplementation(() => start + 11000);
  lookups.movedPast('/wt', 'a1', 'b1', 'main');
  assert.equal(calls, 2, 'asked again after BRANCH_CACHE_MS');
});

type Looks = ReturnType<typeof readBoardLooks>;
const newestIsMoved = (looks: Looks) =>
  Object.values(looks.moves).sort((left, right) => right.seen - left.seen)[0]?.moved === true;
/** Waits until board-looks.json (written by a debounced timer) satisfies `ready`. */
const savedLooks = async (home: string, ready: (looks: Looks) => boolean) => {
  for (let i = 0; i < 100; i++) {
    if (ready(readBoardLooks(home))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail('board-looks.json was not written');
};

test('a restart over the same home answers a moved pair from the file on the first build, and a pair with no answer keeps the branch’s last one', async () => {
  const home = tmp('moved-restart-home');
  const make = (answer: boolean | null) =>
    new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
      movedPast: () => Promise.resolve(answer),
      tipOf: () => Promise.resolve({ tip: 'c1', killed: false }),
    });
  const first = make(true);
  const one = (first as unknown as { looks: { lookups: Lookups } }).looks.lookups;
  assert.equal(one.movedPast('/wt', 'a1', 'b1', 'main'), null);
  one.tipOf('/repo', 'ref');
  await savedLooks(
    home,
    (looks) => Object.keys(looks.moves).length > 0 && Object.keys(looks.tips).length > 0,
  );
  assert.equal(one.movedPast('/wt', 'a1', 'b1', 'main'), true);

  // restart: the look never answers (null), yet the moved pair is known from the file
  const second = make(null);
  const two = (second as unknown as { looks: { lookups: Lookups } }).looks.lookups;
  assert.equal(two.movedPast('/wt', 'a1', 'b1', 'main'), true, 'from the file, not a miss');
  assert.equal(two.tipOf('/repo', 'ref'), 'c1', 'the kept tip stands until a fresh look answers');
  const moved = movedCards({
    cards: [workCard()],
    toldHeads: new Map([['s1', 'a1']]),
    trees: [{ ...tree, head: 'b1' }],
    tipOf: headsOf([{ ...tree, head: 'b1' }]),
    movedPast: two.movedPast,
  });
  assert.equal(moved.size, 1, 'the card is Working, never Ready');

  // a new tip with no answer yet: the branch keeps its last column
  assert.equal(two.movedPast('/wt', 'a1', 'b2', 'main'), true);
  // a branch never looked at has no last column: unchanged (null)
  assert.equal(two.movedPast('/wt', 'z1', 'y1', 'main'), null);
});

test('a restart keeps the newest answer for a branch, not the last pair in the file', async () => {
  const home = tmp('moved-restart-newest-home');
  const answers = new Map([
    ['b1', true],
    ['b2', false],
  ]);
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    movedPast: (_cwd, _told, tip) => Promise.resolve(answers.get(tip) ?? null),
  });
  const one = (board as unknown as { looks: { lookups: Lookups } }).looks.lookups;
  one.movedPast('/wt', 'a1', 'b1', 'main');
  await savedLooks(home, (looks) => Object.keys(looks.moves).length === 1);
  one.movedPast('/wt', 'a1', 'b2', 'main');
  await savedLooks(home, (looks) => Object.keys(looks.moves).length === 2);
  await new Promise((resolve) => setTimeout(resolve, 5)); // b1's use must be later than b2's
  assert.equal(one.movedPast('/wt', 'a1', 'b1', 'main'), true, 'cached hit, the newest use');

  // the file lists b1 then b2, yet b1 was used last: after a restart a new tip reads true until its look answers
  await savedLooks(
    home,
    (looks) =>
      Object.values(looks.moves).some((one) => one.moved) &&
      Object.values(looks.moves).every((one) => one.seen > 0) &&
      newestIsMoved(looks),
  );
  const second = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    movedPast: () => Promise.resolve(null),
  });
  const two = (second as unknown as { looks: { lookups: Lookups } }).looks.lookups;
  assert.equal(two.movedPast('/wt', 'a1', 'b3', 'main'), true);
});

test('the audience-prototype shape: many finished authors, a critic that passed and a story told before later commits: cardPhase from the runs alone says Ready for your review (row 6); the board adds the retell owed (pinned at the top of this file)', () => {
  const when = (hour: number) => new Date(Date.parse('2026-11-23T12:00:00Z') + hour * 3600_000);
  const run = (name: string, hour: number, extra: Partial<LedgerAgent> = {}): LedgerAgent => ({
    sid: '3257531f',
    name,
    state: 'done',
    model: null,
    modelName: null,
    task: 't',
    started: when(hour),
    ended: when(hour + 1),
    outcome: 'done',
    kind: 'author',
    ...extra,
  });
  const runs = [
    run('build-audience', 0),
    run('review-audience', 2, { kind: 'critic', findings: 0 }),
    run('audience-v2', 4),
  ];
  const item = { state: 'started' as const, repo: 'acme/widgets', branch: 'proto/audience' };
  const nowMs = when(30).getTime();
  // the CLI's view: the runs alone (`once-upon card status`), which cannot see that the story is behind the branch
  const fromRuns = cardPhase(item, runs, nowMs);
  assert.equal(fromRuns?.column, 'ready');
  assert.equal(fromRuns?.row, '6');
});
