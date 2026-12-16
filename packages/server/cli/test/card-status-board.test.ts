/** `card status` prints the board's column and its full label (a hold, a wait, the PR and push facts, a local story), read from files only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';

const SID = 'abcdef03';
const HEAD = 'a'.repeat(40);

/** A started card on `feat/x` whose author finished with a commit, and a critic that passed unless `critic` is false. */
function built(options: { critic?: boolean; cwd?: string; title?: string } = {}) {
  const home = tmp('card-board-home');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const card = store.add({ title: options.title ?? 'The card', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'feat/x' });
  registry.start({
    name: 'build-x',
    sid: SID,
    kind: 'author',
    task: 'build',
    card: card.id,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  registry.finish('build-x', {
    sid: SID,
    result: { branch: 'feat/x', commit: 'abc1234', card: card.id },
  });
  if (options.critic !== false) {
    registry.start({ name: 'review-x', sid: SID, kind: 'critic', task: 'review', card: card.id });
    registry.finish('review-x', { sid: SID, findings: 0 });
  }
  const status = async () => {
    const result = await runVerb(home, ['card', 'status', card.id, '--json']);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const text = async () => (await runVerb(home, ['card', 'status', card.id])).stdout;
  return { home, store, registry, card, status, text };
}

const answered = (home: string, pr: { number: number; state: 'open' | 'merged' } | null) =>
  writeJson(path.join(home, 'github-answers.json'), {
    version: 1,
    branches: {
      'acme/widgets@feat/x': {
        at: Date.now(),
        pr: pr && { ...pr, merged_at: null },
      },
    },
    prs: {},
    requested: null,
  });

function localStory(home: string, approved: boolean, card: string, via?: 'push') {
  new BacklogStore(home).link(card, { story: 'story-x' });
  writeJson(path.join(home, 'story-x', 'meta.json'), {
    card,
    kind: 'local',
    repo_path: '/work/widgets',
    repo_name: 'widgets',
    base: 'origin/main',
    head: 'HEAD',
    head_oid: HEAD,
    branch: 'feat/x',
    title: 'Local x',
    built_at: new Date().toISOString(),
  });
  writeJson(path.join(home, 'story-x', 'chapters.json'), { title: 'X', chapters: [] });
  indexStory(home, 'story-x', path.join(home, 'story-x'));
  if (approved) {
    writeJson(path.join(home, 'state', 'story-x', 'review.json'), {
      approval: {
        at: new Date().toISOString(),
        head_oid: HEAD,
        base_oid: null,
        ...(via && { via }),
      },
    });
  }
}

test('a held card with a finished author and a passed critic is On hold, with its reason', async () => {
  const { store, card, status, text } = built();
  store.hold(card.id, true, 'eric', 'waiting on the design');
  const shown = await status();
  assert.equal(shown.board_column, 'hold');
  assert.equal(shown.column_label, 'On hold');
  assert.notEqual(shown.column, 'hold', 'the runs alone say a different column');
  const lines = await text();
  assert.match(lines, /column: On hold \(the board's\): held: waiting on the design/);
  assert.match(lines, /runs say: /);
});

test('an open PR in the last GitHub answer is PR open, with its number and the answer unknown otherwise', async () => {
  const { home, status, text } = built();
  const before = await status();
  assert.equal(before.ready.pr, 'unknown');
  answered(home, { number: 42, state: 'open' });
  const shown = await status();
  assert.equal(shown.board_column, 'pr_open');
  assert.equal(shown.column_label, 'PR open');
  assert.equal(shown.ready.pr_number, 42);
  assert.match(await text(), /column: PR open \(the board's\)/);
  assert.match(await text(), /facts: PR #42 is open, GitHub answered/);
});

test('a pushed branch that GitHub has no PR for is Ready to ship; unpushed it is Ready for your review', async () => {
  const { repo } = localRepo();
  const { home, status } = built({ cwd: repo });
  // the repo's own branch is `feature`; the card is on feat/x
  git(repo, 'branch', '-m', 'feature', 'feat/x');
  answered(home, null);
  const unpushed = await status();
  assert.equal(unpushed.ready.unpushed, 3);
  assert.equal(unpushed.column_label, 'Ready for your review');
  const remote = tmp('remote');
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'feat/x');
  const pushed = await status();
  assert.equal(pushed.ready.unpushed, 0);
  assert.equal(pushed.board_column, 'ship');
  assert.equal(pushed.column_label, 'Ready to ship');
});

test('a waiting card whose critic is owed is Agent checks, labeled "waits for"', async () => {
  const { home, store, card, status, text } = built({ critic: false });
  const base = store.add({ title: 'The base', repo: 'acme/widgets' });
  store.after(card.id, base.id);
  const shown = await status();
  assert.equal(shown.board_column, 'checks');
  assert.equal(shown.column_label, 'Agent checks');
  assert.equal(shown.board_detail, 'waits for The base');
  assert.match(await text(), /column: Agent checks \(the board's\): waits for The base/);
  assert.ok(home);
});

test('a built card with an unreviewed local story is Ready even with its critic owed (world 11); an approved one is Ready to ship', async () => {
  const { home, status, card } = built({ critic: false });
  assert.equal((await status()).column_label, 'Agent checks');
  localStory(home, false, card.id);
  assert.equal((await status()).column_label, 'Ready for your review');
  localStory(home, true, card.id);
  assert.equal((await status()).column_label, 'Ready to ship');
  assert.equal((await status()).approved_via, null);
});

test('a card whose story a push approved says so in its status, for the editor to ask before deploying', async () => {
  const { home, status, card } = built();
  localStory(home, true, card.id, 'push');
  const shown = await status();
  assert.equal(shown.column_label, 'Ready to ship');
  assert.equal(shown.approved_via, 'push');
});

test('a failed author is Error, in words', async () => {
  const { home, registry, card } = built();
  registry.start({ name: 'fix-x', sid: SID, kind: 'author', task: 'fix', card: card.id });
  registry.finish('fix-x', { sid: SID, state: 'failed', outcome: 'broke' });
  const shown = (await runVerb(home, ['card', 'status', card.id])).stdout;
  assert.match(shown, /column: Error \(the board's\)/);
});

test('a started card whose PR merged is Done, with a facts line that says merged', async () => {
  const { home, status, text } = built();
  answered(home, { number: 7, state: 'merged' });
  const shown = await status();
  assert.equal(shown.board_column, 'done');
  assert.equal(shown.column_label, 'Done');
  const lines = await text();
  assert.match(lines, /column: Done \(the board's\)/);
  assert.match(lines, /facts: PR #7 is merged, GitHub answered/);
  assert.doesNotMatch(lines, /no PR answer/);
});

test('a card with no runs is Backlog while open, and not placed once dropped', async () => {
  const home = tmp('card-board-home');
  const store = new BacklogStore(home);
  const open = store.add({ title: 'Open', repo: 'acme/widgets' });
  const dropped = store.add({ title: 'Dropped', repo: 'acme/widgets' });
  store.drop(dropped.id);
  const json = async (id: string) =>
    JSON.parse((await runVerb(home, ['card', 'status', id, '--json'])).stdout);
  assert.equal((await json(open.id)).board_column, 'backlog');
  assert.equal((await json(dropped.id)).board_column, null);
  const lines = (await runVerb(home, ['card', 'status', dropped.id])).stdout;
  assert.match(lines, /column: not known from the files/);
});

test('a built, checked card held for its base (row 5a) is On hold, labeled "waits for <title>"', async () => {
  const { store, card, status, text } = built();
  const base = store.add({ title: 'The base', repo: 'acme/widgets' });
  store.after(card.id, base.id);
  const shown = await status();
  assert.equal(shown.row, '5a');
  assert.equal(shown.board_column, 'hold');
  assert.equal(shown.board_detail, 'waits for The base');
  assert.match(await text(), /column: On hold \(the board's\): waits for The base/);
});

test('a live helper on a built card is Agent checks whatever its story or PR; silent for an hour it holds nothing', async () => {
  const quiet = { at: new Date(Date.now() - 61 * 60000) };
  for (const [story, resting] of [
    [null, 'Ready for your review'],
    [false, 'Ready for your review'],
    [true, 'Ready to ship'],
  ] as const) {
    const { home, registry, card, status } = built();
    if (story !== null) {
      localStory(home, story, card.id);
    }
    assert.equal((await status()).column_label, resting);
    registry.start({ name: 'test-x', sid: SID, kind: 'helper', task: 'test', card: card.id });
    assert.equal((await status()).column_label, 'Agent checks', `${story}`);
    registry.finish('test-x', { sid: SID });
    registry.start({
      name: 'test-y',
      sid: SID,
      kind: 'helper',
      task: 'test',
      card: card.id,
      ...quiet,
    });
    assert.equal((await status()).column_label, resting, `${story}: silent`);
  }
  const { home, registry, card, status } = built();
  answered(home, { number: 42, state: 'open' });
  registry.start({ name: 'test-x', sid: SID, kind: 'helper', task: 'test', card: card.id });
  assert.equal((await status()).column_label, 'Agent checks', 'open PR');
});

test('a live helper on a card that is not built changes nothing', async () => {
  const home = tmp('card-board-home');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'Plain', repo: 'acme/widgets' });
  const before = JSON.parse((await runVerb(home, ['card', 'status', card.id, '--json'])).stdout);
  new AgentRegistry(home).start({
    name: 'test-x',
    sid: SID,
    kind: 'helper',
    task: 'look',
    card: card.id,
  });
  const after = JSON.parse((await runVerb(home, ['card', 'status', card.id, '--json'])).stdout);
  assert.equal(after.board_column, before.board_column);
});
