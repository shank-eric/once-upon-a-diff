// `doctor --fix` moves local stories into the home when their repo, branch and checkout are recorded, and lists the rest.
// It reads a real worktree fixture (git's own common dir gives the main checkout) and a temp home, with no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { storiesToHome } from '../src/orchestration/bridge/story-home.ts';

function storyAt(home: string, dir: string, repoPath: string, branch: string | null) {
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), {
    kind: 'local',
    repo_path: repoPath,
    base: 'main',
    head: 'HEAD',
    ...(branch ? { branch } : {}),
  });
  indexStory(home, path.basename(dir), dir);
}

test('a story with a card that records its id and branch moves into the home; one with no card is listed and stays', () => {
  const fixture = worktreeFixture();
  const home = tmp('migrate-home');
  const worktree = fixture.add('feat/with-card');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'Has card', repo: 'acme/widgets', story: 'local-with-card' });
  store.start(card.id, { branch: 'feat/with-card' });
  const inWorktree = path.join(worktree, '.once-upon', 'local-with-card');
  storyAt(home, inWorktree, worktree, 'feat/with-card');
  // kept after its worktree was cleaned up: no card records it, so nothing says which repo it is
  const kept = path.join(home, 'kept-stories', 'local-no-card');
  storyAt(home, kept, path.join(fixture.trees, 'gone'), 'feat/orphan');

  const dry = storiesToHome(home);
  assert.deepEqual(
    dry.done.map((one) => [one.id, one.action, one.repo, one.checkout]),
    [['local-with-card', 'moved', 'acme/widgets', fixture.main]],
  );
  assert.deepEqual(
    dry.listed.map((one) => [one.id, one.why]),
    [['local-no-card', 'no card records this story and branch']],
  );
  assert.ok(existsSync(inWorktree), 'a dry run moves nothing');
  assert.ok(!existsSync(path.join(home, 'local-with-card')));

  storiesToHome(home, { write: true });
  const moved = path.join(home, 'local-with-card');
  assert.ok(!existsSync(inWorktree));
  const meta = JSON.parse(readFileSync(path.join(moved, 'meta.json'), 'utf8'));
  assert.equal(meta.repo, 'acme/widgets');
  assert.equal(meta.checkout, fixture.main);
  assert.ok(existsSync(kept), 'the listed story stays where it was');
  assert.equal(JSON.parse(readFileSync(path.join(kept, 'meta.json'), 'utf8')).repo, undefined);
});

test('a kept story is filled once (a second run reports nothing); two cards on one story and branch list it; a card with no repo says so', () => {
  const fixture = worktreeFixture();
  const home = tmp('migrate-home2');
  const worktree = fixture.add('feat/kept');
  const store = new BacklogStore(home);
  const one = store.add({ title: 'A', repo: 'acme/widgets', story: 'local-kept' });
  store.start(one.id, { branch: 'feat/kept' });
  const kept = path.join(home, 'kept-stories', 'local-kept');
  storyAt(home, kept, worktree, 'feat/kept');
  indexStory(home, 'local-kept', kept);
  assert.deepEqual(
    storiesToHome(home, { write: true }).done.map((one) => [one.id, one.action]),
    [['local-kept', 'filled']],
  );
  const again = storiesToHome(home, { write: true });
  assert.deepEqual(again.done, []);
  assert.deepEqual(again.listed, []);

  const twin = store.add({ title: 'B', repo: 'acme/widgets', story: 'local-two' });
  store.start(twin.id, { branch: 'feat/two' });
  const dup = store.add({ title: 'B again', repo: 'acme/widgets', story: 'local-two' });
  store.start(dup.id, { branch: 'feat/two' });
  const two = path.join(home, 'kept-stories', 'local-two');
  storyAt(home, two, worktree, 'feat/two');
  indexStory(home, 'local-two', two);
  const bare = store.add({ title: 'C', story: 'local-bare' });
  store.start(bare.id, { branch: 'feat/bare' });
  const none = path.join(home, 'kept-stories', 'local-bare');
  storyAt(home, none, worktree, 'feat/bare');
  indexStory(home, 'local-bare', none);
  const run = storiesToHome(home, { write: true });
  assert.deepEqual(run.done, []);
  assert.deepEqual(run.listed.map((one) => [one.id, one.why]).sort(), [
    ['local-bare', 'the one card that records this story and branch records no repo'],
    ['local-two', 'more than one card records this story and branch'],
  ]);
});
