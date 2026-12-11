import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmp, git, localRepo, githubStory, writeJson, startBridge, runCli } from './helpers.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { seenCheckout } from '@once-upon-a-diff/foundation/repos';
import { mainCheckout, excludeStories, readIndex } from '@once-upon-a-diff/stories/placement';
import type { StoryData } from '@once-upon-a-diff/contracts/types';

const status = (repo: string) => git(repo, 'status', '--porcelain');

test('a local story lives in the home, and leaves the checkout it diffs untouched', async () => {
  const home = tmp('home');
  const { repo, base } = localRepo();
  const made = createLocalStory({ home, repo, base, head: 'HEAD' });
  assert.equal(made.dir, path.join(home, made.id));
  assert.ok(existsSync(path.join(made.dir, 'local.diff')));
  assert.ok(!existsSync(path.join(repo, '.once-upon')), 'nothing written in the checkout');
  assert.equal(status(repo), '', 'git status stays clean');
  assert.equal(readIndex(home)[made.id], undefined, 'only a story in a checkout is indexed');
  const bridge = await startBridge({ home });
  try {
    assert.equal(
      (await bridge.call<StoryData>('GET', `/api/stories/${made.id}`)).body.kind,
      'local',
    );
    await bridge.call('POST', `/api/stories/${made.id}/viewed`, { path: 'one.txt', viewed: true });
    assert.ok(
      existsSync(path.join(home, 'state', made.id, 'viewed.json')),
      'state stays in ~/.once-upon',
    );
  } finally {
    await bridge.close();
  }
});

test("a story told in a worktree is in the home and records the repo's main checkout", () => {
  const home = tmp('home');
  const { repo, base } = localRepo();
  const worktree = path.join(tmp('wts'), 'feature-two');
  git(repo, 'worktree', 'add', '-q', '-b', 'two', worktree);
  const made = createLocalStory({ home, repo: worktree, base, head: 'HEAD' });
  assert.equal(made.dir, path.join(home, made.id));
  assert.ok(!existsSync(path.join(worktree, '.once-upon')));
  assert.equal(status(worktree), '');
  assert.equal(status(repo), '');
  const meta = JSON.parse(readFileSync(path.join(made.dir, 'meta.json'), 'utf8'));
  assert.equal(realpathSync(meta.checkout), realpathSync(repo));
  assert.equal(realpathSync(meta.repo_path), realpathSync(worktree));
  assert.equal(realpathSync(mainCheckout(worktree)), realpathSync(repo));
});

test('once-upon publish writes into the checkout with the commits the story was told from', async () => {
  const home = tmp('home');
  const { repo } = localRepo();
  seenCheckout(home, 'acme/widgets', repo);
  const src = tmp('scratch');
  githubStory(src);
  writeJson(path.join(src, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    title: 'Add widgets',
    author: { login: 'octocat' },
    headRefOid: 'b'.repeat(40),
    baseRefOid: 'a'.repeat(40),
  });
  const published = await runCli(home, ['publish', '--dir', src]);
  assert.equal(published.code, 0, published.stderr);
  const out = published.stdout.trim();
  assert.equal(realpathSync(out), realpathSync(path.join(repo, '.once-upon', 'acme-widgets-7')));
  assert.equal(status(repo), '');
  const meta = JSON.parse(readFileSync(path.join(out, 'meta.json'), 'utf8'));
  assert.equal(meta.head_oid, 'b'.repeat(40), 'the head the story was told from is kept');
  assert.equal(meta.base_oid, 'a'.repeat(40));
  assert.equal(meta.pr_author, 'octocat', "whose PR it is, for Fix before push's own-PR rule");
  const store = new StoryStore({ home });
  assert.equal(
    realpathSync(store.dirOf('acme-widgets-7') as string),
    realpathSync(out),
    'the index finds it',
  );
  assert.equal(
    excludeStories(tmp('not-a-repo')),
    false,
    "outside a checkout there's nothing to exclude",
  );
});
