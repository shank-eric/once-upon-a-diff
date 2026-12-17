/*
 * `card settle`'s sweep (src/features/cards/settle-sweep.ts): a dry run reads and writes nothing, --write journals first and closes only the
 * named rules at the sweep's time, a card changed since the read is skipped, a run that opens during the batch gets its card back, a second
 * sweep changes nothing and --undo restores the cards exactly. Git is a real temp repo; origin, GitHub, the sessions and the stories are stubs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import {
  readSettleJournal,
  writeSettleJournal,
} from '@once-upon-a-diff/adapters/stores/settle-journal';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { closedAtMs } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { planSettle, settleLines, type SettleDeps } from '../src/features/cards/settle-sweep.ts';
import { undoSettle, writeSettle } from '../src/features/cards/settle-write.ts';

const cardOf = (store: BacklogStore, id: string) => store.items().find((one) => one.id === id)!;

const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const REPO = 'acme/widgets';

function repoWithBranches(): string {
  const dir = tmp('settle-repo');
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'branch', 'feat/merged');
  git(dir, 'checkout', '-q', '-b', 'feat/live');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'work');
  git(dir, 'checkout', '-q', 'main');
  return dir;
}

const helperRun = (card: string, more: Partial<LedgerAgent> = {}): LedgerAgent =>
  ({
    sid: 'abcd1234',
    name: `helper-${card.slice(-4)}`,
    state: 'done',
    kind: 'helper',
    card,
    started: new Date(Date.now() - 5 * DAY),
    ended: new Date(Date.now() - 5 * DAY + 60_000),
    ...more,
  }) as LedgerAgent;

interface World {
  home: string;
  store: BacklogStore;
  runs: LedgerAgent[];
  deps: SettleDeps;
  ids: Record<string, string>;
}

/** Cards of every rule, an old author card, a listed card; the runs are the ones in `runs`. */
function world(): World {
  const home = tmp('settle-home');
  const repo = repoWithBranches();
  const store = new BacklogStore(home);
  const old = ago(10);
  const auto = (title: string, more: Record<string, unknown> = {}) =>
    store.add({ title, source: 'agent', repo: REPO, at: old, ...more }).id;
  const ids = {
    c1: auto('c1'),
    c2: auto('c2'),
    author: auto('author'),
    c3gone: auto('gone', { branch: 'feat/gone' }),
    c3merged: auto('merged', { branch: 'feat/merged' }),
    live: auto('live', { branch: 'feat/live' }),
    listed: store.add({ title: 'listed', repo: REPO, at: old }).id,
  };
  const landed = store.add({
    title: 'landed',
    repo: REPO,
    story: 'acme-widgets-5',
    at: ago(20),
  }).id;
  store.start(landed, { branch: 'feat/dup', repo: REPO });
  store.link(landed, { story: 'acme-widgets-5' });
  store.done(landed, { sha: 'a'.repeat(40), mergedAt: ago(15) });
  Object.assign(ids, {
    c5: store.add({
      title: 'dup',
      source: 'story',
      repo: REPO,
      branch: 'feat/dup',
      story: 'acme-widgets-5',
      at: ago(14),
    }).id,
    c4: store.add({ title: 'pr', source: 'pr', repo: REPO, branch: 'feat/pr', pr: 31, at: old }).id,
  });
  const runs = [
    helperRun(ids.c1, { ended: new Date(Date.now() - 60 * DAY) }),
    helperRun(ids.author, { kind: 'author' }),
    helperRun(ids.c3merged),
  ];
  const deps: SettleDeps = {
    agents: () => runs,
    liveSessions: () => Promise.resolve([]),
    checkoutOf: () => repo,
    remoteNames: () => Promise.resolve({ ok: true, names: new Set() }),
    checkMerged: () =>
      Promise.resolve({ number: 31, merge_oid: 'f'.repeat(40), merged_at: ago(3), base: 'main' }),
    storyBlocks: () => false,
  };
  return { home, store, runs, deps, ids };
}

const outcomes = (plan: Awaited<ReturnType<typeof planSettle>>) =>
  Object.fromEntries(
    plan.entries.map(({ item, outcome }) => [
      item.id,
      outcome.kind === 'close' ? outcome.rule : outcome.kind,
    ]),
  );

test('a dry run names each card by its rule and writes nothing', async () => {
  const { home, store, deps, ids } = world();
  const before = readFileSync(store.file, 'utf8');
  const plan = await planSettle(home, deps);
  assert.deepEqual(outcomes(plan), {
    [ids.c1]: 'C1',
    [ids.c2]: 'C2',
    [ids.author]: 'offer',
    [ids.c3gone]: 'C3',
    [ids.c3merged]: 'C3',
    [ids.live]: 'offer',
    [ids.c5]: 'C5',
    [ids.c4]: 'C4',
  });
  const text = settleLines(plan, false).join('\n');
  assert.match(text, /would close 6 of 8/);
  assert.match(text, /C3 its branch is settled: 2/);
  assert.equal(readFileSync(store.file, 'utf8'), before);
});

test('C3 asks origin about a branch gone locally: one origin has stays, an unreachable origin refuses the write', async () => {
  const { home, deps, ids } = world();
  const has = await planSettle(home, {
    ...deps,
    remoteNames: () => Promise.resolve({ ok: true, names: new Set(['feat/gone']) }),
  });
  assert.equal(outcomes(has)[ids.c3gone], 'offer');
  const down = await planSettle(home, {
    ...deps,
    remoteNames: () => Promise.resolve({ ok: false, error: 'no network' }),
  });
  assert.equal(outcomes(down)[ids.c3gone], 'offer');
  assert.equal(down.unreachable.length, 1);
  assert.throws(() => writeSettle(home, down, ['C3'], deps), /needs origin/);
});

test('--write needs rules named, closes only those, at the sweep time, with the journal written first', async () => {
  {
    const { home, store, deps, ids } = world();
    const plan = await planSettle(home, deps);
    assert.throws(() => writeSettle(home, plan, [], deps), /needs --rule/);
    assert.equal(readSettleJournal(home).length, 0);
    let seen = '';
    const spying: SettleDeps = {
      ...deps,
      agents: () => {
        seen ||= JSON.stringify(readSettleJournal(home)[0]?.entries.map((one) => one.status));
        return deps.agents();
      },
    };
    const before = Date.now();
    const done = writeSettle(home, plan, ['C1', 'C2'], spying);
    assert.deepEqual(done, { written: 2, markedDone: 0, skipped: 0, restored: [] });
    // the journal was on disk, every entry planned, when the batch began
    assert.equal(seen, '["planned","planned"]');
    assert.equal(cardOf(store, ids.c1).state, 'dropped');
    assert.equal(cardOf(store, ids.c2).state, 'dropped');
    assert.equal(cardOf(store, ids.c3gone).state, 'open');
    // closed at the sweep's time, not the 60 days ago its last run ended, so compaction does not archive it at once
    const closed = cardOf(store, ids.c1);
    assert.ok(closedAtMs(closed) >= before - 1000);
    const [journal] = readSettleJournal(home);
    assert.equal(journal.at, closed.dropped_at);
    assert.ok(
      Date.parse(journal.entries.find((one) => one.id === ids.c1)?.fact_at ?? '') <
        before - 59 * DAY,
    );
  }
});

test('a card that changed since it was read is skipped', async () => {
  const { home, store, deps, ids } = world();
  const plan = await planSettle(home, deps);
  store.link(ids.c2, { story: 'acme-widgets-9' });
  const done = writeSettle(home, plan, ['C2'], deps);
  assert.deepEqual(done, { written: 0, markedDone: 0, skipped: 1, restored: [] });
  assert.equal(cardOf(store, ids.c2).state, 'open');
  assert.equal(readSettleJournal(home)[0].entries[0].status, 'skipped');
});

test('a run that opens on a card during the batch gets its card back', async () => {
  const { home, store, deps, runs, ids } = world();
  const plan = await planSettle(home, deps);
  let reads = 0;
  const racing: SettleDeps = {
    ...deps,
    agents: () => {
      reads += 1;
      // the batch's own read sees nothing; the read after it finds a run that started in between
      return reads === 1
        ? runs
        : [...runs, helperRun(ids.c2, { state: 'running', ended: null, name: 'late-run' })];
    },
  };
  const done = writeSettle(home, plan, ['C1', 'C2'], racing);
  assert.deepEqual(done.restored, [ids.c2]);
  assert.equal(cardOf(store, ids.c2).state, 'open');
  assert.equal(cardOf(store, ids.c1).state, 'dropped');
  assert.equal(
    readSettleJournal(home)[0].entries.find((one) => one.id === ids.c2)?.status,
    'undone',
  );
});

test('C4 lands a merged PR card at GitHub merge time and --undo leaves it done', async () => {
  const { home, store, deps, ids } = world();
  const plan = await planSettle(home, deps);
  writeSettle(home, plan, ['C4'], deps);
  const card = cardOf(store, ids.c4);
  assert.equal(card.state, 'open');
  assert.ok(card.landed_at);
  const undone = undoSettle(home);
  assert.deepEqual(undone.undone, []);
  assert.match(undone.left[0], /left done/);
  assert.ok(cardOf(store, ids.c4).landed_at);
});

test('a second sweep changes nothing, and --undo makes every card fold as it did before', async () => {
  const { home, store, deps } = world();
  const start = JSON.stringify(store.items());
  const plan = await planSettle(home, deps, ['C1', 'C2', 'C3', 'C5']);
  writeSettle(home, plan, ['C1', 'C2', 'C3', 'C5'], deps);
  assert.notEqual(JSON.stringify(store.items()), start);
  const bytes = readFileSync(store.file, 'utf8');
  const journal = readFileSync(path.join(home, 'card-settle.journal.json'), 'utf8');
  const again = await planSettle(home, deps, ['C1', 'C2', 'C3', 'C5']);
  assert.deepEqual(writeSettle(home, again, ['C1', 'C2', 'C3', 'C5'], deps), {
    written: 0,
    markedDone: 0,
    skipped: 0,
    restored: [],
  });
  assert.equal(readFileSync(store.file, 'utf8'), bytes);
  assert.equal(readFileSync(path.join(home, 'card-settle.journal.json'), 'utf8'), journal);
  const undone = undoSettle(home);
  assert.equal(undone.undone.length, 6);
  // the pr card is C3's when C4 is not named: its branch is gone
  assert.equal(JSON.stringify(store.items()), start);
  assert.deepEqual(undoSettle(home), { undone: [], left: [] });
});

test('--undo with a rule puts back only that rule, and not a card dropped again since', async () => {
  const { home, store, deps, ids } = world();
  const plan = await planSettle(home, deps);
  writeSettle(home, plan, ['C1', 'C2'], deps);
  const undone = undoSettle(home, ['C2']);
  assert.deepEqual(undone.undone, [ids.c2]);
  assert.equal(cardOf(store, ids.c1).state, 'dropped');
  store.undrop(ids.c1, 'test');
  store.drop(ids.c1, 'person');
  const left = undoSettle(home, ['C1']);
  assert.deepEqual(left.undone, []);
  assert.match(left.left[0], /changed since/);
  assert.equal(cardOf(store, ids.c1).state, 'dropped');
});

test('a PR the card holds that is unasked, or not into the default branch, is offered by C3 and C5 alone too', async () => {
  const { home, store, deps } = world();
  const prCard = store.add({
    title: 'forked',
    source: 'story',
    repo: REPO,
    branch: 'feat/gone',
    story: 'acme-widgets-5',
    pr: 77,
    at: ago(10),
  }).id;
  const stacked: SettleDeps = { ...deps, checkMerged: () => Promise.resolve(null) };
  for (const rules of [['C3'], ['C5'], ['C3', 'C5']] as const) {
    const plan = await planSettle(home, stacked, rules);
    assert.equal(outcomes(plan)[prCard], 'offer', rules.join());
  }
});

test("a cached merged PR with no base is closed only on GitHub's own answer; no answer offers the card", async () => {
  const { home, deps, ids } = world();
  mkdirSync(home, { recursive: true });
  writeFileSync(
    path.join(home, 'github-answers.json'),
    JSON.stringify({
      version: 1,
      branches: {},
      prs: {
        [`${REPO}#31`]: {
          at: Date.now(),
          info: { number: 31, state: 'merged', merged_at: ago(3) },
        },
      },
    }),
  );
  const stacked = await planSettle(home, { ...deps, checkMerged: () => Promise.resolve(null) });
  assert.equal(outcomes(stacked)[ids.c4], 'offer');
  const noCheck = await planSettle(home, { ...deps, checkMerged: undefined });
  assert.equal(outcomes(noCheck)[ids.c4], 'offer');
  assert.equal(outcomes(await planSettle(home, deps))[ids.c4], 'C4');
});

test('C3 offers a card with a linked worktree on its branch or at its stored path; a main checkout does not count', async () => {
  const { home, store, deps, ids } = world();
  const repo = deps.checkoutOf(REPO) as string;
  assert.equal(outcomes(await planSettle(home, deps))[ids.c3merged], 'C3');
  const linked = path.join(tmp('settle-wt'), 'merged-wt');
  git(repo, 'worktree', 'add', '-q', linked, 'feat/merged');
  assert.equal(outcomes(await planSettle(home, deps))[ids.c3merged], 'offer');
  git(repo, 'worktree', 'remove', '--force', linked);
  assert.equal(outcomes(await planSettle(home, deps))[ids.c3merged], 'C3');
  git(repo, 'checkout', '-q', 'feat/merged');
  store.link(ids.c3merged, { worktree: repo });
  assert.equal(
    outcomes(await planSettle(home, deps))[ids.c3merged],
    'C3',
    'the main checkout is not a linked worktree',
  );
  git(repo, 'checkout', '-q', 'main');
  const folder = tmp('settle-stored');
  store.link(ids.c3gone, { worktree: folder });
  assert.equal(outcomes(await planSettle(home, deps))[ids.c3gone], 'offer');
});

test('C3 still sees a linked worktree when the repo is recorded by that same worktree', async () => {
  const { home, store, deps, ids } = world();
  const repo = deps.checkoutOf(REPO) as string;
  const linked = path.join(tmp('settle-wt'), 'merged-wt');
  git(repo, 'worktree', 'add', '-q', linked, 'feat/merged');
  store.link(ids.c3merged, { worktree: linked });
  const got = await planSettle(home, { ...deps, checkoutOf: () => linked });
  assert.equal(outcomes(got)[ids.c3merged], 'offer');
});

test('a git failure is unknown, not gone, and a branch live in any known checkout is live', async () => {
  const { home, deps, ids } = world();
  const notRepo = tmp('settle-not-a-repo');
  const broken = await planSettle(home, { ...deps, checkoutsOf: () => [notRepo] });
  assert.equal(outcomes(broken)[ids.c3gone], 'offer');
  const second = repoWithBranches();
  git(second, 'branch', 'feat/gone', 'feat/live');
  const both = await planSettle(home, {
    ...deps,
    checkoutsOf: () => [deps.checkoutOf(REPO) as string, second],
  });
  assert.equal(outcomes(both)[ids.c3gone], 'offer');
  assert.equal(outcomes(both)[ids.c3merged], 'C3');
});

test('--undo says a card no longer in the backlog is archived, not changed', async () => {
  const { home } = world();
  writeSettleJournal(home, [
    {
      at: ago(40),
      rules: ['C1'],
      entries: [
        { id: 'bl_archived01', rule: 'C1', action: 'drop', fact_at: null, status: 'written' },
      ],
    },
  ]);
  const undone = undoSettle(home);
  assert.match(undone.left[0], /archived/);
  assert.ok(!/changed since/.test(undone.left[0]));
});
