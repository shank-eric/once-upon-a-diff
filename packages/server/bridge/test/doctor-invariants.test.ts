import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp, registerRuns } from './helpers.ts';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { doctor } from '@once-upon-a-diff/core/orchestration/bridge/doctor';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { seenCheckout } from '@once-upon-a-diff/foundation/repos';

// `once-upon doctor` reports the facts that hold between cards, runs and the default branch (state's invariants.ts): one open
// card per repo branch and per story, no open card whose work is in the default branch, no open run on a closed card.
// Over a temp home, report only. The predicates' own cases are in state/test/invariants.test.ts.

const SID = 'eeea873a';
const REPO = 'acme/widgets';

async function lines(home: string): Promise<string[]> {
  const out: string[] = [];
  await doctor(home, { token: 't', port: 1 }, { out: (text) => out.push(text) });
  return out;
}
const line = (all: string[], name: string) => all.find((one) => one.includes(`${name}:`)) ?? '';

test('two open cards on one repo branch are reported, and a dropped one is not', async () => {
  const home = tmp('doctor-inv-branch');
  const store = new BacklogStore(home);
  store.add({ title: 'one', repo: REPO, branch: 'feat/x' });
  assert.match(line(await lines(home), 'One card per branch'), /^PASS/);
  const second = store.add({ title: 'two', repo: 'Acme/Widgets', branch: 'feat/x' });
  const found = line(await lines(home), 'One card per branch');
  assert.match(found, /^WARN/);
  assert.match(found, /1 to look at/);
  assert.match(found, new RegExp(second.id));
  assert.match(found, /feat\/x/);
  store.drop(second.id);
  assert.match(line(await lines(home), 'One card per branch'), /^PASS/);
});

test('a default branch with several cards is not a shared feature branch', async () => {
  const home = tmp('doctor-inv-default');
  const store = new BacklogStore(home);
  store.add({ title: 'one', repo: REPO, branch: 'main' });
  store.add({ title: 'two', repo: REPO, branch: 'main' });
  assert.match(line(await lines(home), 'One card per branch'), /^PASS/);
});

test('two open cards that name one story are reported', async () => {
  const home = tmp('doctor-inv-story');
  const store = new BacklogStore(home);
  store.add({ title: 'one', repo: REPO, branch: 'feat/a', story: 'local-thing' });
  assert.match(line(await lines(home), 'One card per story'), /^PASS/);
  store.add({ title: 'two', repo: REPO, branch: 'feat/b', story: 'local-thing' });
  const found = line(await lines(home), 'One card per story');
  assert.match(found, /^WARN/);
  assert.match(found, /local-thing/);
});

test('two open cards that hold one PR are reported; a dropped one is not', async () => {
  const home = tmp('doctor-inv-pr');
  const store = new BacklogStore(home);
  store.add({ title: 'one', repo: REPO, branch: 'feat/a', pr: 7, source: 'pr' });
  assert.match(line(await lines(home), 'One card per PR'), /^PASS/);
  const second = store.add({ title: 'two', repo: 'Acme/Widgets', branch: 'feat/b', pr: 7 });
  const found = line(await lines(home), 'One card per PR');
  assert.match(found, /^WARN/);
  assert.match(found, new RegExp(`${second.id}.*#7`));
  store.drop(second.id);
  assert.match(line(await lines(home), 'One card per PR'), /^PASS/);
});

test('an open card with a PR and no branch is reported', async () => {
  const home = tmp('doctor-inv-pr-branch');
  const store = new BacklogStore(home);
  store.add({ title: 'one', repo: REPO, branch: 'feat/a', pr: 7, source: 'pr' });
  assert.match(line(await lines(home), 'PR cards have a branch'), /^PASS/);
  const bare = store.add({ title: 'two', repo: REPO, pr: 8, source: 'pr' });
  const found = line(await lines(home), 'PR cards have a branch');
  assert.match(found, /^WARN/);
  assert.match(found, new RegExp(`${bare.id}.*PR 8`));
});

test('an open card whose recorded tip is in the default branch is reported; one whose tip is not, is not', async () => {
  const home = tmp('doctor-inv-landed');
  const fixture = worktreeFixture('widgets', `git@github.com:${REPO}.git`);
  seenCheckout(home, REPO, fixture.main);
  const tree = fixture.add('feat/x');
  fixture.commit(tree, 'work');
  const tip = git(tree, 'rev-parse', 'HEAD').trim();
  const store = new BacklogStore(home);
  const card = store.add({ title: 'work', repo: REPO, branch: 'feat/x' });
  store.start(card.id, { branch: 'feat/x', repo: REPO, by: 'test' });
  registerRuns(home, {
    sid: SID,
    name: 'author-one',
    kind: 'author',
    card: card.id,
    repo: REPO,
    branch: 'feat/x',
    started: '2026-12-01T10:00:00Z',
    now: { state: 'done', at: '2026-12-01T11:00:00Z', result: { commit: tip, card: card.id } },
  });
  assert.match(line(await lines(home), 'Landed cards'), /^PASS/, 'the tip is not in main yet');
  git(fixture.main, 'merge', '-q', '--ff-only', 'feat/x');
  const found = line(await lines(home), 'Landed cards');
  assert.match(found, /^WARN/);
  assert.match(found, new RegExp(`${card.id}.*${tip.slice(0, 9)}`));
  store.done(card.id, { sha: tip });
  assert.match(line(await lines(home), 'Landed cards'), /^PASS/, 'a landed card is closed');
});

test('a card whose work was cherry-picked into the default branch is reported', async () => {
  const home = tmp('doctor-inv-picked');
  const fixture = worktreeFixture('widgets', `git@github.com:${REPO}.git`);
  seenCheckout(home, REPO, fixture.main);
  const tree = fixture.add('feat/x');
  fixture.commit(tree, 'work');
  const tip = git(tree, 'rev-parse', 'HEAD').trim();
  const card = new BacklogStore(home).add({ title: 'work', repo: REPO, branch: 'feat/x' });
  registerRuns(home, {
    sid: SID,
    name: 'author-one',
    kind: 'author',
    card: card.id,
    repo: REPO,
    branch: 'feat/x',
    started: '2026-12-01T10:00:00Z',
    now: { state: 'done', at: '2026-12-01T11:00:00Z', result: { commit: tip, card: card.id } },
  });
  assert.match(line(await lines(home), 'Landed cards'), /^PASS/, 'not in main yet');
  fixture.commit(fixture.main, 'other work', 5); // main moves on, so the pick is a new commit, never the tip itself
  git(fixture.main, 'cherry-pick', tip);
  assert.throws(
    () => git(fixture.main, 'merge-base', '--is-ancestor', tip, 'main'),
    'the tip itself is not in main',
  );
  const found = line(await lines(home), 'Landed cards');
  assert.match(found, /^WARN/);
  assert.match(found, new RegExp(`${card.id}.*${tip.slice(0, 9)}`));
});

test('an open card on the default branch is not landed just because that branch holds its own tip', async () => {
  const home = tmp('doctor-inv-on-main');
  const fixture = worktreeFixture('widgets', `git@github.com:${REPO}.git`);
  seenCheckout(home, REPO, fixture.main);
  const tree = fixture.add('feat/x');
  fixture.commit(tree, 'work');
  const tip = git(tree, 'rev-parse', 'HEAD').trim();
  const card = new BacklogStore(home).add({ title: 'work', repo: REPO, branch: 'main' });
  registerRuns(home, {
    sid: SID,
    name: 'author-one',
    kind: 'author',
    card: card.id,
    repo: REPO,
    branch: 'main',
    started: '2026-12-01T10:00:00Z',
    now: { state: 'done', at: '2026-12-01T11:00:00Z', result: { commit: tip, card: card.id } },
  });
  assert.match(line(await lines(home), 'Landed cards'), /^PASS/, 'the recorded tip is not in main');
});

test('a run still going on a landed or dropped card is reported', async () => {
  const home = tmp('doctor-inv-runs');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'work', repo: REPO, branch: 'feat/x' });
  store.start(card.id, { branch: 'feat/x', repo: REPO, by: 'test' });
  registerRuns(home, {
    sid: SID,
    name: 'author-one',
    kind: 'author',
    card: card.id,
    repo: REPO,
    branch: 'feat/x',
    started: '2026-12-01T10:00:00Z',
  });
  assert.match(line(await lines(home), 'Closed cards’ runs'), /^PASS/);
  store.done(card.id, { sha: 'abc1234' });
  const found = line(await lines(home), 'Closed cards’ runs');
  assert.match(found, /^WARN/);
  assert.match(found, new RegExp(`author-one.*${card.id}`));
});
