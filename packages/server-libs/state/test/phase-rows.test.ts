import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PHASE_ROWS,
  cardPhase,
  holdsWaiting,
  isDeadQuestion,
} from '../src/queues/backlog/phase.ts';
import type { LedgerAgent } from '../src/records/agents/ledger.ts';

// cardPhase says which row of the ADR-25 table decided the column (`once-upon card status` prints it)
const NOW = Date.parse('2026-11-16T15:00:00Z');
const minutes = (count: number) => new Date(NOW - count * 60000);
const run = (extra: Partial<LedgerAgent>): LedgerAgent => ({
  sid: 'abcdef01',
  name: 'self-aaaaaa',
  state: 'running',
  model: null,
  modelName: null,
  task: 't',
  started: minutes(60),
  ended: null,
  outcome: null,
  kind: 'author',
  ...extra,
});
const plain = { state: 'started' as const, repo: 'acme/widgets', branch: 'feat/x' };
const done = run({ state: 'done', ended: minutes(30) });
const passed = run({
  kind: 'critic',
  name: 'review',
  state: 'done',
  ended: minutes(20),
  findings: 0,
});

test('every branch of cardPhase names its row', () => {
  const cases: Array<[string, ReturnType<typeof cardPhase>]> = [
    ['1', cardPhase(plain, [run({})], NOW)],
    ['1', cardPhase(plain, [run({ state: 'waiting' })], NOW)],
    ['1', cardPhase(plain, [run({ state: 'plan' })], NOW)],
    [
      '1r',
      cardPhase({ ...plain, research: true }, [run({ kind: 'research', name: 'research-x' })], NOW),
    ],
    ['1b', cardPhase({ ...plain, reset_at: minutes(10).toISOString() }, [done], NOW)],
    ['2', cardPhase(plain, [done, run({ kind: 'critic', name: 'review' })], NOW)],
    ['3', cardPhase(plain, [run({ state: 'failed', ended: minutes(5) })], NOW)],
    [
      '3b',
      cardPhase(
        plain,
        [
          run({ state: 'done', ended: minutes(30) }),
          run({ kind: 'storyteller', name: 'story-x', lastEvent: minutes(1) }),
        ],
        NOW,
      ),
    ],
    [
      '3c',
      cardPhase(
        plain,
        [done, passed, run({ kind: 'helper', name: 'test-x', lastEvent: minutes(1) })],
        NOW,
      ),
    ],
    [
      '4',
      cardPhase(
        plain,
        [
          run({ state: 'done', ended: minutes(30) }),
          run({ kind: 'critic', name: 'review', state: 'done', ended: minutes(20), findings: 2 }),
        ],
        NOW,
      ),
    ],
    ['5', cardPhase(plain, [done], NOW)],
    ['5a', cardPhase(plain, [done, passed], NOW, { skipsReview: false, waits: true })],
    ['6', cardPhase(plain, [done, passed], NOW)],
    ['7', cardPhase({ ...plain, branch: null }, [run({ state: 'done', ended: minutes(30) })], NOW)],
  ];
  for (const [row, phase] of cases) {
    assert.equal(phase?.row, row);
    assert.ok(Object.hasOwn(PHASE_ROWS, row));
  }
  assert.equal(Object.keys(PHASE_ROWS).length, 12);
});

test('a live helper holds a built card in Agent checks (row 3c); finished, silent past its limit or on an unbuilt card it holds nothing', () => {
  const helper = (over: Partial<LedgerAgent>) =>
    run({ kind: 'helper', name: 'test-x', started: minutes(300), lastEvent: minutes(1), ...over });
  assert.equal(cardPhase(plain, [done, passed, helper({})], NOW)?.column, 'checks');
  assert.equal(cardPhase(plain, [done, passed, helper({})], NOW)?.row, '3c');
  const finished = helper({ state: 'done', ended: minutes(2) });
  assert.equal(cardPhase(plain, [done, passed, finished], NOW)?.row, '6');
  const hourSilent = helper({ lastEvent: minutes(61) });
  assert.equal(cardPhase(plain, [done, passed, hourSilent], NOW)?.row, '6');
  const justUnder = helper({ lastEvent: minutes(59) });
  assert.equal(cardPhase(plain, [done, passed, justUnder], NOW)?.row, '3c');
  const silent = helper({ lastEvent: minutes(25 * 60) });
  assert.equal(cardPhase(plain, [done, passed, silent], NOW)?.row, '6');
  const unbuilt = { ...plain, state: 'open' as const };
  assert.deepEqual(cardPhase(unbuilt, [helper({})], NOW), cardPhase(unbuilt, [], NOW));
});

test('a storyteller silent for 61 minutes holds nothing, one silent for 59 minutes still holds Agent checks; other runs keep the 24 hour cutoff', () => {
  const done = run({ state: 'done', ended: minutes(300) });
  const storyteller = (silent: number) =>
    run({
      kind: 'storyteller',
      name: 'story-x',
      started: minutes(300),
      lastEvent: minutes(silent),
    });
  assert.equal(cardPhase(plain, [done, storyteller(59)], NOW)?.row, '3b');
  assert.equal(cardPhase(plain, [done, passed, storyteller(61)], NOW)?.row, '6');
  // a critic silent 61 minutes is not dead yet (the 24 hour cutoff is only for a storyteller to leave)
  const critic = run({
    kind: 'critic',
    name: 'review',
    started: minutes(300),
    lastEvent: minutes(61),
  });
  assert.equal(cardPhase(plain, [done, critic], NOW)?.row, '2');
});

test('the rows read the same in every repo: no repo name decides one', () => {
  const rows = (repo: string) =>
    [
      [done],
      [done, run({ kind: 'critic', name: 'review' })],
      [
        done,
        run({ kind: 'critic', name: 'review', state: 'done', ended: minutes(20), findings: 2 }),
      ],
      [done, passed],
    ].map((runs) => cardPhase({ ...plain, repo }, runs, NOW)?.row);
  for (const repo of ['larmor', 'once-upon-a-diff', 'everfi-frontend', 'acme/widgets']) {
    assert.deepEqual(rows(repo), ['5', '2', '4', '6']);
  }
});

test('row 5: a built card with no passing critic is Agent checks (never Waiting), and a failed or stopped critic does not pass', () => {
  assert.deepEqual(
    [cardPhase(plain, [done], NOW)?.column, cardPhase(plain, [done, passed], NOW)?.column],
    ['checks', 'ready'],
  );
  for (const state of ['failed', 'stopped'] as const) {
    const critic = run({ kind: 'critic', name: 'review', state, ended: minutes(20) });
    assert.equal(cardPhase(plain, [done, critic], NOW)?.row, '5');
  }
  // a critic still running is Agent checks, not Waiting
  const running = run({ kind: 'critic', name: 'review' });
  assert.equal(cardPhase(plain, [done, running], NOW)?.column, 'checks');
});

test('row 5 keeps its built guard: a card with no branch (nothing built) and a finished run is Done, in any repo', () => {
  for (const repo of ['larmor', 'acme/widgets']) {
    for (const state of ['started', 'open'] as const) {
      assert.equal(cardPhase({ state, repo, branch: null }, [done], NOW)?.row, '7');
    }
  }
});

test('row 5: a recorded skip lets the built card through to row 6', () => {
  const skipped = { ...plain, critic_skipped: true };
  assert.deepEqual(
    [cardPhase(skipped, [done], NOW)?.row, cardPhase(skipped, [done], NOW)?.column],
    ['6', 'ready'],
  );
  // the skip does not hide an open critic
  assert.equal(cardPhase(skipped, [done, run({ kind: 'critic', name: 'r' })], NOW)?.row, '2');
});

test('row 6: skipsReview makes the finished card Ready to ship, whatever the repo is called', () => {
  for (const repo of ['larmor', 'acme/widgets']) {
    const item = { ...plain, repo };
    assert.equal(cardPhase(item, [done, passed], NOW)?.column, 'ready');
    assert.equal(cardPhase(item, [done, passed], NOW, { skipsReview: false })?.column, 'ready');
    assert.equal(cardPhase(item, [done, passed], NOW, { skipsReview: true })?.column, 'ship');
  }
});

test('a landed card is not built: no critic holds it, and it reads Done (row 7)', () => {
  const landed = { ...plain, landed_at: new Date(NOW - 10 * 60000).toISOString() };
  assert.deepEqual(
    [cardPhase(landed, [done], NOW)?.row, cardPhase(landed, [done], NOW)?.column],
    ['7', 'done'],
  );
  assert.equal(cardPhase({ ...landed, critic_skipped: true }, [done], NOW)?.row, '7');
});

test('a failed work run is Error, an acknowledged or stopped one is back in Backlog, tried, with no commit on the card', () => {
  const failed = run({ state: 'failed', ended: minutes(5) });
  assert.deepEqual(cardPhase(plain, [failed], NOW), {
    column: 'error',
    when: NOW - 5 * 60000,
    tried: false,
    row: '3',
  });
  for (const over of [
    { state: 'failed' as const, acked: minutes(1) },
    { state: 'stopped' as const },
  ]) {
    const phase = cardPhase(plain, [{ ...failed, ...over }], NOW);
    assert.deepEqual([phase?.column, phase?.tried, phase?.row], ['backlog', true, '3']);
  }
});

test('an acknowledged or stopped run on a built card keeps it built: a commit on the run, or an earlier done run with one', () => {
  const made = { commit: 'a'.repeat(40), branch: 'feat/x' };
  const earlier = run({ name: 'first', state: 'done', ended: minutes(40), result: made });
  const failed = run({ state: 'failed', ended: minutes(5), started: minutes(50) });
  const over = [{ state: 'failed' as const, acked: minutes(1) }, { state: 'stopped' as const }];
  for (const one of over) {
    // the sweep recorded the commit on the run itself
    const own = cardPhase(plain, [{ ...failed, ...one, result: made }], NOW);
    assert.deepEqual([own?.column, own?.row], ['checks', '5']);
    // an earlier hand-back holds it
    const after = cardPhase(plain, [earlier, { ...failed, ...one }], NOW);
    assert.deepEqual([after?.column, after?.row], ['checks', '5']);
    // a critic passed: Ready for review
    const checked = cardPhase(plain, [earlier, passed, { ...failed, ...one }], NOW);
    assert.deepEqual([checked?.column, checked?.row], ['ready', '6']);
    // someday still sets it aside
    const parked = cardPhase({ ...plain, someday: true }, [earlier, { ...failed, ...one }], NOW);
    assert.deepEqual([parked?.column, parked?.tried], ['backlog', true]);
  }
  // unacknowledged stays Error
  assert.equal(cardPhase(plain, [earlier, failed], NOW)?.column, 'error');
});

test('a failed fix round after a critic with findings keeps the findings due, never Ready', () => {
  const made = { commit: 'a'.repeat(40), branch: 'feat/x' };
  const first = run({
    name: 'first',
    state: 'done',
    started: minutes(90),
    ended: minutes(60),
    result: made,
  });
  const found = run({
    kind: 'critic',
    name: 'review',
    state: 'done',
    ended: minutes(40),
    findings: 2,
  });
  const fix = run({ name: 'fix', state: 'stopped', started: minutes(30), ended: minutes(10) });
  const phase = cardPhase(plain, [first, found, fix], NOW);
  assert.deepEqual([phase?.column, phase?.row], ['checks', '4']);
});

test('a work run parked on your story review is Ready, a question is Waiting', () => {
  assert.equal(cardPhase(plain, [run({ state: 'waiting', review: true })], NOW)?.column, 'ready');
  assert.equal(cardPhase(plain, [run({ state: 'waiting' })], NOW)?.column, 'waiting');
  // no critic has passed: the phase says so, and the board keeps it out of On hold
  assert.equal(cardPhase(plain, [run({ state: 'waiting', review: true })], NOW)?.criticOwed, true);
  const passed = run({ kind: 'critic', name: 'review', state: 'done', ended: minutes(20) });
  const parked = run({ state: 'waiting', review: true });
  assert.equal(cardPhase(plain, [parked, passed], NOW)?.criticOwed, undefined);
});

test('only a work run’s or a storyteller’s question holds a card in Waiting: not a story review, a critic or a helper', () => {
  assert.equal(holdsWaiting(run({ state: 'waiting' })), true);
  assert.equal(holdsWaiting(run({ state: 'waiting', kind: 'storyteller' })), true);
  assert.equal(holdsWaiting(run({ state: 'waiting', review: true })), false);
  assert.equal(holdsWaiting(run({ state: 'waiting', kind: 'storyteller', review: true })), false);
  assert.equal(holdsWaiting(run({ state: 'waiting', kind: 'critic' })), false);
  assert.equal(holdsWaiting(run({ state: 'waiting', kind: 'helper' })), false);
  assert.equal(holdsWaiting(run({ state: 'running' })), false);
});

test('a waiting critic or helper on a built card reads Agent checks, never Waiting (rows 2 and 5): live or dead', () => {
  const asking = (kind: 'critic' | 'helper', silent: number) =>
    run({ kind, name: `${kind}-x`, state: 'waiting', lastEvent: minutes(silent) });
  const live = cardPhase(plain, [done, asking('critic', 5)], NOW);
  assert.deepEqual([live?.column, live?.row], ['checks', '2']);
  const helper = cardPhase(plain, [done, asking('helper', 5)], NOW);
  assert.deepEqual([helper?.column, helper?.row], ['checks', '5']);
  // a critic silent for over a day is dead: row 2 does not hold, and no row reads it as a question
  const dead = cardPhase(plain, [done, asking('critic', 30 * 60)], NOW);
  assert.notEqual(dead?.column, 'waiting');
  assert.equal(dead?.row, '5');
});

test('a live storyteller’s question is Waiting (row 3b); a dead one’s, parked on your story review, or finished holds nothing', () => {
  const telling = (over: Partial<LedgerAgent>) =>
    run({ kind: 'storyteller', name: 'story-x', state: 'waiting', lastEvent: minutes(5), ...over });
  const asked = cardPhase(plain, [done, telling({})], NOW);
  assert.deepEqual([asked?.column, asked?.row], ['waiting', '3b']);
  // the session died: silent for over a day, the card reads as if it were not there (built: Ready for your review)
  const dead = cardPhase(plain, [done, telling({ lastEvent: minutes(30 * 60) })], NOW);
  assert.notEqual(dead?.column, 'waiting');
  assert.notEqual(dead?.row, '3b');
  // parked on your story review, live or not, is not a question
  const review = cardPhase(plain, [done, telling({ review: true })], NOW);
  assert.notEqual(review?.column, 'waiting');
  assert.notEqual(review?.row, '3b');
  assert.equal(isDeadQuestion(telling({}), NOW), false);
  assert.equal(isDeadQuestion(telling({ lastEvent: minutes(30 * 60) }), NOW), true);
  assert.equal(isDeadQuestion(telling({ review: true, lastEvent: minutes(30 * 60) }), NOW), false);
  assert.equal(isDeadQuestion(run({ lastEvent: minutes(30 * 60), state: 'waiting' }), NOW), false);
});

test('a landed card (backlog done) is Done, not Ready for your review, whatever its finished runs say', () => {
  const landed = { ...plain, landed_at: minutes(10).toISOString() };
  const author = run({ state: 'done', ended: minutes(30) });
  const storyteller = run({
    kind: 'storyteller',
    name: 'story-x',
    state: 'done',
    ended: minutes(20),
  });
  // the same card not yet landed is Ready for your review (row 6)
  assert.equal(cardPhase(plain, [author, passed, storyteller], NOW)?.row, '6');
  for (const repo of [plain.repo, 'larmor']) {
    const phase = cardPhase({ ...landed, repo }, [author, passed, storyteller], NOW);
    assert.deepEqual([phase?.column, phase?.row, phase?.when], ['done', '7', NOW - 10 * 60000]);
  }
  // an open storyteller or a critic with findings does not hold it either; past its Done hour it is off the board
  const holdingStory = run({ kind: 'storyteller', name: 'story-y', lastEvent: minutes(1) });
  assert.equal(cardPhase(landed, [author, holdingStory], NOW)?.column, 'done');
  assert.equal(cardPhase({ ...landed, landed_at: minutes(90).toISOString() }, [author], NOW), null);
});

test('row 1b: a park (reopen or someday; a hold is not one) newer than every run is Backlog; a run, a beat or a landing after it is not', () => {
  const parked = (minutesAgo: number) => ({
    ...plain,
    reset_at: minutes(minutesAgo).toISOString(),
  });
  // parked after the finished run, with a critic that passed: Backlog, not Ready for your review (row 6) or Waiting (row 5)
  for (const runs of [[done], [done, passed]]) {
    const phase = cardPhase(parked(10), runs, NOW);
    assert.deepEqual([phase?.column, phase?.tried, phase?.row], ['backlog', false, '1b']);
    assert.equal(phase?.when, NOW - 10 * 60000);
  }
  // an unacknowledged failure parked after it is Backlog (tried), not Error; a stopped one the same
  const failed = run({ state: 'failed', ended: minutes(30) });
  assert.deepEqual(
    [cardPhase(parked(10), [failed], NOW)?.column, cardPhase(parked(10), [failed], NOW)?.tried],
    ['backlog', true],
  );
  assert.equal(cardPhase(plain, [failed], NOW)?.column, 'error');
  // an open critic or storyteller that began before the park keeps the card on the board (not row 1b)
  const criticBefore = run({
    kind: 'critic',
    name: 'review',
    started: minutes(25),
    lastEvent: minutes(25),
  });
  assert.equal(cardPhase(parked(10), [done, criticBefore], NOW)?.row, '2');
  const tellerBefore = run({
    kind: 'storyteller',
    name: 'story',
    started: minutes(25),
    lastEvent: minutes(25),
  });
  assert.notEqual(cardPhase(parked(10), [done, tellerBefore], NOW)?.row, '1b');
  // new work after the park ends it: an open work run (row 1), a finished run or a critic that began after it
  assert.equal(cardPhase(parked(40), [run({ started: minutes(35) })], NOW)?.row, '1');
  assert.equal(cardPhase(parked(40), [done], NOW)?.row, '5');
  assert.equal(cardPhase(parked(40), [done, passed], NOW)?.row, '6');
  // a beat after the park on an open run keeps the card Working (row 1 reads it first anyway)
  assert.equal(
    cardPhase(parked(10), [run({ started: minutes(60), lastEvent: minutes(2) })], NOW)?.column,
    'working',
  );
  // a landed card is Done whatever it was parked for
  assert.equal(
    cardPhase({ ...parked(10), landed_at: minutes(5).toISOString() }, [done], NOW)?.row,
    '7',
  );
  // a park with no work run on the card is not this row
  assert.notEqual(cardPhase(parked(10), [passed], NOW)?.row, '1b');
});

test('an agent-made card on a branch is built once its author finished done with a commit: rows 5 and 6 with no backlog start', () => {
  const implicit = { ...plain, state: 'open' as const, source: 'agent' as const };
  const committed = run({ state: 'done', ended: minutes(30), result: { commit: 'abc1234' } });
  const openCritic = run({ kind: 'critic', name: 'review', lastEvent: minutes(1) });
  assert.equal(cardPhase(implicit, [committed, passed], NOW)?.row, '6');
  assert.equal(cardPhase(implicit, [committed, passed], NOW)?.column, 'ready');
  assert.equal(cardPhase(implicit, [committed], NOW)?.row, '5');
  assert.equal(cardPhase(implicit, [committed, openCritic], NOW)?.row, '2');
  // no commit: not built, and an open card on a branch is Backlog, not Done; no branch: Done, as before
  assert.equal(cardPhase(implicit, [done, passed], NOW), undefined);
  assert.equal(cardPhase({ ...implicit, branch: null }, [committed, passed], NOW)?.row, '7');
  assert.equal(cardPhase({ ...plain, source: 'backlog' }, [committed, passed], NOW)?.row, '6');
});

test('an open card on a branch (no backlog start): no runs is Backlog; a finished committed author with an open PR is built, whoever listed it', () => {
  const listed = { ...plain, state: 'open' as const, source: 'backlog' as const };
  assert.equal(cardPhase(listed, [], NOW)?.column, undefined);
  const committed = run({ state: 'done', ended: minutes(60 * 30), result: { commit: 'abc1234' } });
  const open = { pr: 'open' as const, pushed: true };
  const phase = cardPhase(listed, [committed, passed], NOW, { ready: open });
  assert.equal(phase?.row, '6');
  assert.equal(phase?.column, 'pr_open');
  // a card with an open PR is never off the board, even with no commit recorded
  assert.equal(
    cardPhase(listed, [{ ...done, ended: minutes(60 * 30) }], NOW, { ready: open })?.row,
    '6',
  );
  // a finished planner is no build: the open card stays in Backlog, never off the board
  assert.equal(cardPhase(listed, [{ ...done, ended: minutes(60 * 30) }], NOW), undefined);
});

test('row 5 cases 3a-3d: a started card nobody is running, or with no critic passed, is Agent checks, never Waiting', () => {
  const helper = run({ kind: 'helper', name: 'planner', state: 'done', ended: minutes(30) });
  // 3a / 3d: started on a branch, no author run (a planner finished, or no agent at all)
  assert.deepEqual(
    [cardPhase(plain, [helper], NOW), cardPhase(plain, [], NOW)].map((phase) => [
      phase?.column,
      phase?.row,
    ]),
    [
      ['checks', '5'],
      ['checks', '5'],
    ],
  );
  // 3b: author done, no critic yet; 3c: the latest critic failed
  const failed = run({ kind: 'critic', name: 'review', state: 'failed', ended: minutes(20) });
  assert.equal(cardPhase(plain, [done], NOW)?.column, 'checks');
  assert.equal(cardPhase(plain, [done, failed], NOW)?.column, 'checks');
});

test('row 5a: a built and checked card waiting for another card is On hold; a critic owed keeps it in Agent checks (row 5)', () => {
  const waits = (runs: ReturnType<typeof run>[], item = plain) =>
    cardPhase(item, runs, NOW, { skipsReview: false, waits: true });
  // a critic is owed: an agent has work, so row 5 (Agent checks) reads before the wait
  assert.equal(waits([done])?.row, '5');
  assert.equal(waits([done])?.column, 'checks');
  assert.equal(waits([])?.row, '5');
  assert.equal(waits([run({ state: 'waiting' })])?.row, '1');
  assert.equal(waits([run({})])?.row, '1');
  assert.equal(waits([run({ state: 'failed', ended: minutes(5) })])?.row, '3');
  assert.equal(waits([done, run({ kind: 'critic', name: 'review' })])?.row, '2');
  // findings owed stay Agent checks (row 4)
  const found = run({
    kind: 'critic',
    name: 'review',
    state: 'done',
    ended: minutes(20),
    findings: 2,
  });
  assert.equal(waits([run({ state: 'done', ended: minutes(30) }), found])?.row, '4');
  // a passed critic, or a skipped one: nothing for an agent, On hold until the other card lands
  assert.equal(waits([done, passed])?.row, '5a');
  assert.equal(waits([done, passed])?.column, 'hold');
  assert.equal(waits([done], { ...plain, critic_skipped: true } as typeof plain)?.row, '5a');
  // the base landed (waits false): the card goes on to row 6
  assert.equal(
    cardPhase(plain, [done, passed], NOW, { skipsReview: false, waits: false })?.row,
    '6',
  );
});

test('a card whose only run is a finished plan author (no commit, outcome "plan: ...") is not built: not Agent checks', () => {
  const plan = run({ state: 'done', ended: minutes(30), outcome: 'plan: GO, cards A, B' });
  const verdict = cardPhase(plain, [plan], NOW);
  assert.equal(verdict, undefined);
  // the same run on an open card with a branch says nothing either
  assert.equal(cardPhase({ ...plain, state: 'open' }, [plan], NOW), undefined);
  // a later author that committed builds it
  const built = run({
    name: 'build',
    state: 'done',
    ended: minutes(10),
    outcome: 'committed',
    result: { commit: 'abc1234def', branch: 'feat/x' },
  });
  assert.equal(cardPhase(plain, [plan, built], NOW)?.row, '5');
  // an author that finished with no commit and no "plan" outcome still reads as built, as before
  assert.equal(cardPhase(plain, [done], NOW)?.row, '5');
});

test('a plan run marked planned (no outcome) is not built; a plan-only card with an open PR is still PR open', () => {
  const planned = run({ state: 'done', ended: minutes(30), outcome: null, planned: true });
  assert.equal(cardPhase(plain, [planned], NOW), undefined);
  const open = { pr: 'open' as const, pushed: true };
  const phase = cardPhase(plain, [planned], NOW, { ready: open });
  assert.equal(phase?.row, '6');
  assert.equal(phase?.column, 'pr_open');
});

test('row 4 does not hold a critic whose findings were left for the reader: Ready, or On hold when it waits', () => {
  const critic = (extra: Partial<LedgerAgent> = {}) =>
    run({
      kind: 'critic',
      name: 'review',
      state: 'done',
      ended: minutes(20),
      findings: 2,
      ...extra,
    });
  const marked = { leftForReader: minutes(10) };
  assert.equal(cardPhase(plain, [done, critic()], NOW)?.row, '4');
  assert.equal(cardPhase(plain, [done, critic(marked)], NOW)?.row, '6');
  assert.equal(cardPhase(plain, [done, critic(marked)], NOW, { waits: true })?.row, '5a');
  // a newer critic with findings and no mark brings the card back to Agent checks
  const newer = critic({ name: 'review2', ended: minutes(5) });
  assert.equal(cardPhase(plain, [done, critic(marked), newer], NOW)?.row, '4');
});

test('findings still open after row 4 stay on the card as a tag: left (marked) or lapsed (silent past 24 h)', () => {
  const author = run({ state: 'done', ended: minutes(26 * 60) });
  const critic = (extra: Partial<LedgerAgent> = {}) =>
    run({
      kind: 'critic',
      name: 'review',
      state: 'done',
      ended: minutes(25 * 60),
      findings: 2,
      ...extra,
    });
  const fresh = cardPhase(plain, [done, critic({ ended: minutes(20) })], NOW);
  assert.equal(fresh?.row, '4');
  assert.equal(fresh?.findings, undefined);
  const left = cardPhase(plain, [author, critic({ leftForReader: minutes(24 * 60) })], NOW);
  assert.equal(left?.row, '6');
  assert.equal(left?.findings, 'left');
  const lapsed = cardPhase(plain, [author, critic()], NOW);
  assert.equal(lapsed?.row, '6');
  assert.equal(lapsed?.findings, 'lapsed');
  // held for a base: the tag rides on row 5a
  const held = cardPhase(plain, [author, critic()], NOW, { waits: true });
  assert.equal(held?.row, '5a');
  assert.equal(held?.findings, 'lapsed');
  // no findings, or a newer critic with none: no tag
  assert.equal(cardPhase(plain, [author, critic({ findings: 0 })], NOW)?.findings, undefined);
  const clean = critic({ name: 'review2', ended: minutes(60), findings: 0 });
  assert.equal(cardPhase(plain, [author, critic(), clean], NOW)?.findings, undefined);
  // a done fix run after the critic clears it; a stopped one does not clear them
  const fix = run({ name: 'fix', state: 'done', ended: minutes(60) });
  assert.equal(cardPhase(plain, [author, critic(), fix], NOW)?.findings, undefined);
  const committed = run({
    state: 'done',
    ended: minutes(26 * 60),
    outcome: 'committed',
    result: { commit: 'abc1234def', branch: 'feat/x' },
  });
  const failed = run({ name: 'fix', state: 'stopped', ended: minutes(60) });
  // a stopped fix round after a lapsed critic leaves the tag (row 6), not Agent checks again; after a fresh one, row 4 still holds
  const afterLapsed = cardPhase(plain, [committed, critic(), failed], NOW);
  assert.equal(afterLapsed?.row, '6');
  assert.equal(afterLapsed?.findings, 'lapsed');
  assert.equal(
    cardPhase(plain, [committed, critic({ ended: minutes(30) }), failed], NOW)?.row,
    '4',
  );
  // an open fix run: Working, no tag
  const open = run({ name: 'fix', state: 'running', ended: null });
  assert.equal(cardPhase(plain, [author, critic(), open], NOW)?.findings, undefined);
});

// a card marked research: an open research run is Working (row 1r), its done hand-back lands it (row 7, `done` event), failed or stopped changes nothing
const researching = run({ kind: 'research', name: 'research-x' });
const researchCard = { ...plain, branch: null, research: true };

test('row 1r: an open research run on a research card is Working, even on a branch that would read Agent checks', () => {
  assert.deepEqual(
    [
      cardPhase(researchCard, [researching], NOW)?.column,
      cardPhase(researchCard, [researching], NOW)?.row,
    ],
    ['working', '1r'],
  );
  const onBranch = cardPhase({ ...plain, research: true }, [researching], NOW);
  assert.deepEqual([onBranch?.column, onBranch?.row], ['working', '1r']);
  assert.equal(cardPhase(plain, [researching], NOW)?.row, '5', 'an unmarked card reads as it did');
});

test('a research run that handed back done lands the card: Done (row 7), with no critic owed', () => {
  const handedBack = run({
    kind: 'research',
    name: 'research-x',
    state: 'done',
    ended: minutes(5),
  });
  const landed = { ...researchCard, landed_at: minutes(5).toISOString() };
  const phase = cardPhase(landed, [handedBack], NOW);
  assert.deepEqual([phase?.column, phase?.row], ['done', '7']);
});

test('a failed or stopped research run is not Done and the card is as it was', () => {
  for (const state of ['failed', 'stopped'] as const) {
    const ended = run({ kind: 'research', name: 'research-x', state, ended: minutes(5) });
    const phase = cardPhase(researchCard, [ended], NOW);
    assert.notEqual(phase?.column, 'done');
    assert.equal(phase, cardPhase({ ...researchCard, research: false }, [ended], NOW));
  }
});

test('row 1r: a research run waiting on a question is Waiting, not Backlog', () => {
  const waiting = run({ kind: 'research', name: 'research-x', state: 'waiting' });
  const phase = cardPhase(researchCard, [waiting], NOW);
  assert.deepEqual([phase?.column, phase?.row], ['waiting', '1r']);
});
