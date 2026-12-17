import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { githubStory } from '@once-upon-a-diff/test-kit/stories';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { recordedTips } from '@once-upon-a-diff/state/queues/backlog/landing/index';
import { dispatchRun, finishRun, handbackRun, startRun } from '../src/features/runs/service.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

/*
 * handbackRun records what a run made from the run's branch ref, never the HEAD of the folder it was registered in (the main
 * checkout), and finishes with what `agent finish` does.
 */

const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;

function world() {
  const home = tmp('handback-home');
  const fixture = worktreeFixture();
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A card', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat-x', repo: 'acme/widgets' });
  const dispatch = (over: Partial<Parameters<typeof dispatchRun>[1]> = {}) =>
    dispatchRun(home, {
      card: item.id,
      role: 'author',
      cwd: fixture.main,
      session: SESSION,
      check: 'ok',
      task: 'do it',
      ...over,
    });
  const run = (name: string) => new AgentRegistry(home).agents().find((one) => one.name === name)!;
  return { home, fixture, store, card: item.id, dispatch, run };
}

test('done records the branch tip, the branch and the card: the tip of refs/heads, not main’s HEAD', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  const mainHead = git(ctx.fixture.main, 'rev-parse', 'HEAD');
  const tip = git(tree, 'rev-parse', 'HEAD');
  const done = handbackRun(ctx.home, 'feat-x', { outcome: 'built' });
  assert.deepEqual(done.warnings, []);
  assert.notEqual(tip, mainHead);
  assert.equal(ctx.run('feat-x').state, 'done');
  assert.deepEqual(ctx.run('feat-x').result, { commit: tip, branch: 'feat-x', card: ctx.card });
});

test('after an amend it reads the final tip; two commits finish with a warning', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  ctx.fixture.commit(tree, 'two', 2);
  const done = handbackRun(ctx.home, 'feat-x', {});
  assert.match(done.warnings.join('\n'), /2 commits above main: the rule is one commit/);
  assert.equal(ctx.run('feat-x').result?.commit, git(tree, 'rev-parse', 'HEAD'));
});

test('a branch with no commit of its own finishes with the card alone, and says so', async () => {
  const ctx = world();
  await ctx.dispatch();
  ctx.fixture.add('feat-x');
  const done = handbackRun(ctx.home, 'feat-x', { outcome: 'capped; notes hold the rest' });
  assert.match(done.warnings.join('\n'), /no commit of its own/);
  assert.deepEqual(ctx.run('feat-x').result, { card: ctx.card });
});

test('--no-commit records only the card, even with a commit on the branch', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  handbackRun(ctx.home, 'feat-x', { noCommit: true });
  assert.deepEqual(ctx.run('feat-x').result, { card: ctx.card });
});

test('--no-commit of an author with a dirty worktree records no "left uncommitted changes"', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  writeFileSync(path.join(tree, 'notes.txt'), 'not committed\n');
  const done = handbackRun(ctx.home, 'feat-x', { noCommit: true });
  assert.doesNotMatch(done.warnings.join('\n'), /uncommitted/);
  assert.equal(ctx.run('feat-x').uncommitted, undefined);
  // without --no-commit the same worktree is recorded
  const other = world();
  await other.dispatch();
  writeFileSync(path.join(other.fixture.add('feat-x'), 'notes.txt'), 'not committed\n');
  handbackRun(other.home, 'feat-x', {});
  assert.equal(other.run('feat-x').uncommitted, true);
});

test('--plan leaves the run in plan with the outcome "plan written"; the planner’s finish then records the card only', async () => {
  const ctx = world();
  await ctx.dispatch({ plan: true, check: undefined });
  const moved = handbackRun(ctx.home, 'feat-x', { plan: true });
  assert.equal(moved.ended, false);
  assert.equal(ctx.run('feat-x').state, 'plan');
  assert.equal(ctx.run('feat-x').outcome, 'plan written');
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'a planner that committed notes');
  handbackRun(ctx.home, 'feat-x', { outcome: 'plan checked' });
  assert.deepEqual(ctx.run('feat-x').result, { card: ctx.card });
});

test('waiting and review need an outcome; waiting moves the run, review parks it', async () => {
  const ctx = world();
  await ctx.dispatch();
  assert.throws(() => handbackRun(ctx.home, 'feat-x', { state: 'waiting' }), /needs --outcome/);
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'which one?' });
  assert.equal(ctx.run('feat-x').state, 'waiting');
  assert.equal(ctx.run('feat-x').outcome, 'which one?');
  handbackRun(ctx.home, 'feat-x', { state: 'review', outcome: 'story-1' });
  assert.equal(ctx.run('feat-x').review, true);
});

test('a carded critic finishes with --findings; without it the registry refuses', async () => {
  const ctx = world();
  ctx.fixture.add('feat-x');
  await ctx.dispatch({ role: 'critic', check: undefined, task: undefined });
  assert.throws(() => handbackRun(ctx.home, 'review-feat-x', {}), /findings count/);
  handbackRun(ctx.home, 'review-feat-x', { findings: '0', outcome: 'none' });
  assert.equal(ctx.run('review-feat-x').findings, 0);
  assert.equal(ctx.run('review-feat-x').state, 'done');
});

test('it finds the run under the editor’s session when the caller is another session, and --sid picks one of two', async () => {
  const ctx = world();
  await ctx.dispatch();
  const done = handbackRun(ctx.home, 'feat-x', { prefer: '99999999', outcome: 'x' });
  assert.equal(done.run.sid, SID);
  assert.equal(ctx.run('feat-x').state, 'done');
  // two sessions with an open run of one name: the caller must say which
  const other = tmp('handback-two');
  for (const sid of ['aaaaaaaa', 'bbbbbbbb']) {
    await startRun(other, { name: 'dup', sid, task: 't', role: 'helper', cwd: ctx.fixture.main });
  }
  assert.throws(() => handbackRun(other, 'dup', {}), /more than one session/);
  handbackRun(other, 'dup', { sid: 'bbbbbbbb' });
  const runs = new AgentRegistry(other).agents();
  assert.equal(runs.find((one) => one.sid === 'bbbbbbbb')?.state, 'done');
  assert.equal(runs.find((one) => one.sid === 'aaaaaaaa')?.state, 'running');
});

test('a finished run says it already finished', async () => {
  const ctx = world();
  await ctx.dispatch();
  handbackRun(ctx.home, 'feat-x', {});
  assert.throws(() => handbackRun(ctx.home, 'feat-x', {}), /already finished/);
});

test('handback runs the finish stamp: a branchless card takes the branch the run made', async () => {
  const ctx = world();
  const bare = ctx.store.add({ title: 'No branch', repo: 'acme/widgets' });
  const tree = ctx.fixture.add('feat-bare');
  ctx.fixture.commit(tree, 'one');
  await startRun(ctx.home, {
    name: 'bare-run',
    role: 'author',
    card: bare.id,
    task: 'do it',
    cwd: tree,
    sid: SID,
  });
  const stored = () => new BacklogStore(ctx.home).items().find((one) => one.id === bare.id);
  assert.equal(stored()?.branch, null);
  handbackRun(ctx.home, 'bare-run', {});
  assert.equal(stored()?.branch, 'feat-bare');
});

test('a storyteller parking its story for review links that story to the card; a non-story outcome links nothing', async () => {
  const ctx = world();
  githubStory(path.join(ctx.home, 'story-one'));
  indexStory(ctx.home, 'story-one', path.join(ctx.home, 'story-one'));
  const stored = () => new BacklogStore(ctx.home).items().find((one) => one.id === ctx.card);
  ctx.fixture.add('feat-x');
  await ctx.dispatch({ role: 'storyteller', check: undefined });
  assert.equal(stored()?.story, null);
  handbackRun(ctx.home, 'story-feat-x', { state: 'waiting', outcome: 'which chapter order?' });
  assert.equal(stored()?.story, null, 'a question names no story');
  handbackRun(ctx.home, 'story-feat-x', { state: 'review', outcome: 'story-one' });
  assert.equal(stored()?.story, 'story-one');
});

test('a storyteller finishing (hand-back or agent finish) with the story id links it to the card', async () => {
  const ctx = world();
  githubStory(path.join(ctx.home, 'story-two'));
  indexStory(ctx.home, 'story-two', path.join(ctx.home, 'story-two'));
  const stored = () => new BacklogStore(ctx.home).items().find((one) => one.id === ctx.card);
  ctx.fixture.add('feat-x');
  await ctx.dispatch({ role: 'storyteller', check: undefined });
  handbackRun(ctx.home, 'story-feat-x', { outcome: 'story-two built' });
  assert.equal(stored()?.story, 'story-two');
  assert.equal(ctx.run('story-feat-x').state, 'done');

  const other = world();
  githubStory(path.join(other.home, 'story-three'));
  indexStory(other.home, 'story-three', path.join(other.home, 'story-three'));
  other.fixture.add('feat-x');
  await other.dispatch({ role: 'storyteller', check: undefined });
  finishRun(other.home, 'story-feat-x', { outcome: 'story-three', sid: SID });
  const linked = new BacklogStore(other.home).items().find((one) => one.id === other.card);
  assert.equal(linked?.story, 'story-three');
});

test('an author naming a story in its outcome does not link it: only a storyteller does', async () => {
  const ctx = world();
  githubStory(path.join(ctx.home, 'story-four'));
  indexStory(ctx.home, 'story-four', path.join(ctx.home, 'story-four'));
  await ctx.dispatch();
  handbackRun(ctx.home, 'feat-x', { state: 'review', outcome: 'story-four' });
  const card = new BacklogStore(ctx.home).items().find((one) => one.id === ctx.card);
  assert.equal(card?.story, null);
});

test('a waiting hand-back holds the branch tip; a finish with nothing typed records it, and backlog land can match it', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  const tip = git(tree, 'rev-parse', 'HEAD');
  const held = handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'which one?' });
  assert.deepEqual(held.warnings, []);
  assert.equal(ctx.run('feat-x').heldCommit, tip);
  assert.equal(ctx.run('feat-x').result ?? null, null);
  // the branch is gone before the finish: the held commit stands
  git(ctx.fixture.main, 'worktree', 'remove', '--force', tree);
  git(ctx.fixture.main, 'branch', '-D', 'feat-x');
  finishRun(ctx.home, 'feat-x', { outcome: 'finished from the board' });
  assert.equal(ctx.run('feat-x').result?.commit, tip);
  assert.equal(ctx.run('feat-x').result?.branch, 'feat-x');
  const events = new AgentRegistry(ctx.home).events();
  assert.equal(recordedTips(events).get(ctx.card), tip);
});

test('a waiting hand-back holds nothing before a commit, on a plan, or from a non-author; running again clears it', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'which one?' });
  assert.equal(ctx.run('feat-x').heldCommit, undefined);
  ctx.fixture.commit(tree, 'one');
  handbackRun(ctx.home, 'feat-x', { plan: true });
  assert.equal(ctx.run('feat-x').heldCommit, undefined);
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'q' });
  assert.ok(ctx.run('feat-x').heldCommit);
  new AgentRegistry(ctx.home).state('feat-x', { state: 'running', sid: SID });
  assert.equal(ctx.run('feat-x').heldCommit, undefined);
});

test('a branch reset to main holds nothing', async () => {
  const ctx = world();
  await ctx.dispatch();
  ctx.fixture.add('feat-x');
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'q' });
  assert.equal(ctx.run('feat-x').heldCommit, undefined);
});

test('a held waiting run whose branch was fast-forwarded into main still records its held commit on a done hand-back, and backlog land matches it', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  const tip = git(tree, 'rev-parse', 'HEAD');
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'capped' });
  git(ctx.fixture.main, 'merge', '--ff-only', 'feat-x');
  handbackRun(ctx.home, 'feat-x', { outcome: 'capped; notes hold the rest' });
  assert.equal(ctx.run('feat-x').result?.commit, tip);
  assert.equal(recordedTips(new AgentRegistry(ctx.home).events()).get(ctx.card), tip);
});

test('a held waiting run whose branch is gone records its held commit on a done hand-back', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  const tip = git(tree, 'rev-parse', 'HEAD');
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'capped' });
  git(ctx.fixture.main, 'worktree', 'remove', '--force', tree);
  git(ctx.fixture.main, 'branch', '-D', 'feat-x');
  handbackRun(ctx.home, 'feat-x', { outcome: 'capped; notes hold the rest' });
  assert.equal(ctx.run('feat-x').result?.commit, tip);
});

test('a held waiting run whose branch was fast-forwarded into main records its held commit on agent finish with the card', async () => {
  const ctx = world();
  await ctx.dispatch();
  const tree = ctx.fixture.add('feat-x');
  ctx.fixture.commit(tree, 'one');
  const tip = git(tree, 'rev-parse', 'HEAD');
  handbackRun(ctx.home, 'feat-x', { state: 'waiting', outcome: 'capped' });
  git(ctx.fixture.main, 'merge', '--ff-only', 'feat-x');
  finishRun(ctx.home, 'feat-x', { outcome: 'done', result: { card: ctx.card } });
  assert.equal(ctx.run('feat-x').result?.commit, tip);
});
