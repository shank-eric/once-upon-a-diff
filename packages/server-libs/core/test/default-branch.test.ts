/*
 * One default-branch resolver (adapters' defaultBranchRefOf): for a repo whose default is `trunk` (origin/HEAD set, origin/HEAD
 * missing, no origin at all) every caller resolves the same branch, and the callers that read the branch through a ref use the
 * ref the resolver found, never an origin ref that is not there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import {
  defaultBranchBases,
  defaultBranchOf,
  defaultBranchOfAsync,
  defaultBranchRefOf,
  defaultBranchRefOfAsync,
  revParse,
  runGitAsync,
} from '@once-upon-a-diff/adapters/git';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { baseRefs, retellOwed } from '../src/features/review/carry-approval.ts';
import { inDefaultBranch } from '../src/features/review/default-branch.ts';
import { defaultBranch } from '../src/features/runs/checkout.ts';

/** A repo on `branch` with one commit; `init` is what its init.defaultBranch says (git's own, never the machine's). */
function repoOn(branch: string, init: string): { repo: string; tip: string } {
  const repo = tmp('repo');
  git(repo, 'init', '-q', '-b', branch);
  git(repo, 'config', 'init.defaultBranch', init);
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  return { repo, tip: git(repo, 'rev-parse', 'HEAD') };
}

/** A repo on `trunk` with an origin that has it, and origin/HEAD set or removed. */
function withOrigin(setHead: boolean): { repo: string; tip: string } {
  const made = repoOn('trunk', 'zzz');
  const bare = tmp('origin');
  git(bare, 'init', '-q', '--bare', '-b', 'trunk');
  git(made.repo, 'remote', 'add', 'origin', bare);
  git(made.repo, 'push', '-q', 'origin', 'trunk');
  git(made.repo, 'fetch', '-q', 'origin');
  if (setHead) {
    git(made.repo, 'remote', 'set-head', 'origin', 'trunk');
  } else {
    git(made.repo, 'remote', 'set-head', 'origin', '-d');
  }
  return made;
}

const worlds: Record<string, { make: () => { repo: string; tip: string }; ref: string }> = {
  'origin/HEAD set': { make: () => withOrigin(true), ref: 'refs/remotes/origin/trunk' },
  // no usual name here, so it finds trunk through init.defaultBranch
  'origin/HEAD missing': {
    make: () => {
      const made = withOrigin(false);
      git(made.repo, 'config', 'init.defaultBranch', 'trunk');
      return made;
    },
    ref: 'refs/remotes/origin/trunk',
  },
  // no origin: init.defaultBranch names it, and only the local branch exists
  'no origin, init.defaultBranch': {
    make: () => repoOn('trunk', 'trunk'),
    ref: 'refs/heads/trunk',
  },
};

for (const [name, { make, ref }] of Object.entries(worlds)) {
  test(`every caller resolves trunk: ${name}`, async () => {
    const { repo, tip } = make();
    assert.deepEqual(defaultBranchRefOf(repo), { name: 'trunk', ref });
    assert.deepEqual(await defaultBranchRefOfAsync(repo), { name: 'trunk', ref });
    assert.equal(defaultBranchOf(repo), 'trunk');
    assert.equal(await defaultBranchOfAsync(repo), 'trunk');
    assert.equal(defaultBranch(repo), 'trunk');
    assert.deepEqual(baseRefs(repo, undefined), [...new Set(['refs/heads/trunk', ref])]);
    assert.equal(await inDefaultBranch(repo, tip), ref.startsWith('refs/remotes/origin/'));
    assert.ok(revParse(repo, ref), 'the ref the callers read exists');
  });
}

test('no origin and no init.defaultBranch: the usual names, local only, and nothing built on origin', async () => {
  const { repo, tip } = repoOn('main', 'zzz');
  assert.deepEqual(defaultBranchRefOf(repo), { name: 'main', ref: 'refs/heads/main' });
  assert.deepEqual(await defaultBranchRefOfAsync(repo), { name: 'main', ref: 'refs/heads/main' });
  assert.deepEqual(baseRefs(repo, 'refs/heads/other'), ['refs/heads/other', 'refs/heads/main']);
  assert.equal(await inDefaultBranch(repo, tip), false); // only origin's copy counts as delivered
  assert.ok(revParse(repo, baseRefs(repo, undefined)[0]));
});

test('nothing found: null, and the string callers say main', async () => {
  const { repo, tip } = repoOn('feature', 'zzz');
  assert.equal(defaultBranchRefOf(repo), null);
  assert.equal(await defaultBranchRefOfAsync(repo), null);
  assert.equal(defaultBranch(repo), 'main');
  assert.deepEqual(baseRefs(repo, undefined), []);
  assert.equal(await inDefaultBranch(repo, tip), false);
});

const commitFile = (repo: string, name: string): void => {
  writeFileSync(path.join(repo, name), `${name}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', name);
};

/** `trunk` with origin/HEAD set and local trunk two commits ahead of origin's (deploys never push), and `feature` built on origin's tip. */
function localAhead(): { repo: string; base: string } {
  const { repo, tip } = withOrigin(true);
  // a GitHub name, so the story is found by its repo; origin's refs are already fetched
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
  git(repo, 'switch', '-q', '-c', 'feature');
  commitFile(repo, 'f1.txt');
  git(repo, 'switch', '-q', 'trunk');
  commitFile(repo, 'm1.txt');
  commitFile(repo, 'm2.txt');
  return { repo, base: tip };
}

test('baseRefs and the bases of retellOwed keep local trunk beside origin/trunk when local runs ahead', () => {
  const { repo } = localAhead();
  const found = defaultBranchRefOf(repo)!;
  assert.deepEqual(defaultBranchBases(found), ['refs/heads/trunk', 'refs/remotes/origin/trunk']);
  assert.deepEqual(baseRefs(repo, undefined), ['refs/heads/trunk', 'refs/remotes/origin/trunk']);
});

test('retellOwed: a fixer that only rebased onto local trunk, which is ahead of origin/trunk, owes no retell', async () => {
  const home = tmp('home');
  const { repo, base } = localAhead();
  const { dir } = createLocalStory({ home, repo, base, head: 'feature' });
  // told: the chapters were written over the branch tip
  const metaPath = path.join(dir, 'meta.json');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  writeFileSync(metaPath, JSON.stringify({ ...meta, told_head_oid: meta.head_oid }));
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'rebase', '-q', 'trunk');
  const run = {
    role: 'fixer',
    state: 'done',
    card: 'bl_test',
    repo: 'acme/widgets',
    branch: 'feature',
    name: 'fix-feature',
  } as unknown as LedgerAgent;
  assert.equal(await retellOwed(home, run), null, 'a pure rebase is not a change');
  // a real change on top is owed
  commitFile(repo, 'f2.txt');
  assert.equal(await retellOwed(home, run), 'bl_test');
});

test('an origin ref of a usual name beats a local-only init.defaultBranch branch', async () => {
  // origin has master only; the checkout has a local main, which init.defaultBranch names; origin/HEAD is unset
  const { repo } = repoOn('master', 'main');
  const bare = tmp('origin');
  git(bare, 'init', '-q', '--bare', '-b', 'master');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'master');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'branch', 'main');
  const origin = { name: 'master', ref: 'refs/remotes/origin/master' };
  assert.deepEqual(defaultBranchRefOf(repo), origin);
  assert.deepEqual(await defaultBranchRefOfAsync(repo), origin);
});

test('the async resolver asks through the runner it is given', async () => {
  const { repo } = withOrigin(true);
  const seen: string[][] = [];
  const found = await defaultBranchRefOfAsync(repo, async (cwd, args) => {
    seen.push(args);
    return await runGitAsync(cwd, args);
  });
  assert.equal(found?.name, 'trunk');
  assert.ok(seen.length >= 1);
  assert.equal(await defaultBranchOfAsync(repo, async () => ({ code: 1, stdout: '' })), null);
});

test('an origin/HEAD that names a deleted branch is not trusted: every resolver falls to local main', async () => {
  const { repo } = repoOn('main', 'zzz');
  const bare = tmp('origin');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  // origin/HEAD still points at master, which `fetch --prune` removed after the rename
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  const want = { name: 'main', ref: 'refs/remotes/origin/main' };
  assert.deepEqual(defaultBranchRefOf(repo), want);
  assert.deepEqual(await defaultBranchRefOfAsync(repo), want);
  assert.equal(defaultBranch(repo), 'main');
  assert.equal(await defaultBranchOfAsync(repo), 'main'); // the board scanner's call

  const lone = repoOn('main', 'zzz').repo; // no origin/main: local main
  git(lone, 'update-ref', 'refs/remotes/origin/master', 'HEAD');
  git(lone, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
  git(lone, 'update-ref', '-d', 'refs/remotes/origin/master');
  assert.equal(defaultBranch(lone), 'main');
  assert.equal(await defaultBranchOfAsync(lone), 'main');
});
