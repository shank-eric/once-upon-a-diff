// A push counts as approving the story (review/approve-on-push.ts), with the timer and the plain-merge rule. A temp home
// and a temp git repo; a push is simulated by moving the local origin/<branch> ref (the code never reads the network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { createLocalStory } from '@once-upon-a-diff/stories/local/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { readPushed } from '@once-upon-a-diff/stories/pushed';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { AutoReview } from '../src/features/review/github-watcher.ts';
import { lookForPush, rememberOrigin } from '../src/features/review/approve-on-push.ts';
import { clearApproval } from '../src/features/review/approve.ts';
import { isPlainMergeOn } from '../src/features/review/carry/approval.ts';
import { localEntries, markStoryReviewed } from '../src/features/review/story-lists.ts';
import { moveBranch } from '../src/features/runs/move-branch.ts';
import { approveAtHead } from '../src/features/review/approve-runs.ts';

const commitFile = (repo: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};

/** What a `git push` leaves in the remote-tracking ref's reflog. */
const push = (repo: string, sha: string) =>
  git(repo, 'update-ref', '-m', 'update by push', 'refs/remotes/origin/feature', sha);

/** What a `git fetch` leaves. */
const fetched = (repo: string, sha: string) =>
  git(repo, 'update-ref', '-m', 'fetch origin: fast-forward', 'refs/remotes/origin/feature', sha);

/** A story told over `feature` (two commits over `main`), with the baseline it took at telling. */
function world({ pushedBefore = false, narrative = 'Told.' } = {}) {
  const home = tmp('home');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('sessions') });
  const { repo, base } = localRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(repo, 'branch', 'main', base);
  const head = git(repo, 'rev-parse', 'feature');
  if (pushedBefore) {
    push(repo, head);
  }
  const chapters = path.join(tmp('ch'), 'chapters.json');
  const plan = {
    title: 'Two commits',
    chapters: [{ refs: [], title: 'C', narrative, files: ['one.txt', 'lib/two.js', 'gone.txt'] }],
  };
  writeJson(chapters, plan);
  const { id } = createLocalStory({ home, repo, base, head: 'feature', chapters });
  const stories = new StoryStore({ home });
  const inbox = new Inbox(home);
  const deps = { home, stories, inbox };
  const approvals = () =>
    inbox.readFrom(0).entries.filter((entry) => entry.type === 'approved') as unknown as {
      via?: string;
    }[];
  const tell = (files?: string[], text?: string) => {
    writeJson(chapters, {
      ...plan,
      chapters: [
        {
          ...plan.chapters[0],
          files: files ?? plan.chapters[0].files,
          narrative: text ?? plan.chapters[0].narrative,
        },
      ],
    });
    return createLocalStory({ home, repo, base, head: 'feature', chapters, id });
  };
  const writeChapters = () => tell(undefined, 'Told.');
  return { home, repo, base, head, id, stories, inbox, deps, approvals, tell, writeChapters };
}

test('telling a story stores what origin held: nothing before a push, the tip when it was already there', () => {
  const fresh = world();
  assert.equal(readPushed(fresh.home, fresh.id)?.oid, null);
  const there = world({ pushedBefore: true });
  assert.equal(readPushed(there.home, there.id)?.oid, there.head);
});

test('a retell at the same head keeps the baseline, a retell at a new head takes the tip then', () => {
  const { home, id, repo, head, tell } = world();
  push(repo, head);
  tell();
  assert.equal(readPushed(home, id)?.oid, null);
  const next = commitFile(repo, 'next.txt', 'n\n', 'next');
  tell(['one.txt', 'lib/two.js', 'gone.txt', 'next.txt']);
  assert.equal(readPushed(home, id)?.oid, head);
  assert.notEqual(next, head);
});

test('a first look at a branch that was already on origin approves nothing', async () => {
  const { deps, id, stories, approvals } = world({ pushedBefore: true });
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(approvals().length, 0);
});

test('a push of the told head approves once, via push', async () => {
  const { deps, id, repo, head, stories, approvals } = world();
  push(repo, head);
  assert.equal(await lookForPush(deps, id), true);
  const approval = readApproval(stories, id);
  assert.equal(approval?.head_oid, head);
  assert.equal(approval?.via, 'push');
  assert.equal(approvals().length, 1);
  assert.equal(approvals()[0].via, 'push');
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(approvals().length, 1);
});

test('extra commits pushed with the head approve nothing and the baseline moves on', async () => {
  const { deps, id, repo, home, head, stories, approvals } = world();
  const extra = commitFile(repo, 'extra.txt', 'x\n', 'unseen');
  push(repo, extra);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(approvals().length, 0);
  assert.equal(readPushed(home, id)?.oid, extra);
  const [entry] = localEntries(stories, { now: Date.now() });
  assert.equal(entry.told_head_oid, head);
  assert.notEqual(extra, head);
});

test('an undone push approval is not approved again by the push that is already there', async () => {
  const { deps, id, repo, head, stories, approvals } = world();
  push(repo, head);
  await lookForPush(deps, id);
  clearApproval(stories, id);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(approvals().length, 1);
});

test('origin moving while the story is approved still moves the baseline, so an undo is not re-approved', async () => {
  const { deps, id, repo, head, stories, home } = world();
  approveAtHead(
    deps,
    {
      id,
      ref: { story: id, kind: 'local', title: 't', repo: null },
      branch: 'feature',
      checkout: repo,
      base: 'main',
      headOid: head,
      baseOid: null,
    },
    { id, repo: null, branch: 'feature' },
  );
  push(repo, head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readPushed(home, id)?.oid, head);
  clearApproval(stories, id);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
});

test('a push made while chapters are unwritten approves nothing, not even once they are written', async () => {
  const { deps, id, repo, head, home, stories, approvals, writeChapters } = world({
    narrative: '',
  });
  push(repo, head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(readPushed(home, id)?.oid, head);
  writeChapters();
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(approvals().length, 0);
});

test('a push of the complete story after an early one approves', async () => {
  const { deps, id, repo, base, head, stories, writeChapters } = world({ narrative: '' });
  push(repo, head);
  assert.equal(await lookForPush(deps, id), false);
  writeChapters();
  push(repo, base);
  assert.equal(await lookForPush(deps, id), false);
  push(repo, head);
  assert.equal(await lookForPush(deps, id), true);
  assert.equal(readApproval(stories, id)?.via, 'push');
});

test('the page push (assumeMoved) with chapters unwritten approves nothing', async () => {
  const { deps, id, repo, head, home, stories } = world({ narrative: '' });
  fetched(repo, head);
  assert.equal(await lookForPush(deps, id, { assumeMoved: true }), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(readPushed(home, id)?.oid, head);
});

test('the page push (assumeMoved) approves a story with no baseline stored', async () => {
  const { deps, id, repo, head, home, stories } = world();
  fetched(repo, head);
  const { rmSync } = await import('node:fs');
  rmSync(path.join(home, 'state', id, 'pushed.json'), { force: true });
  assert.equal(await lookForPush(deps, id), false);
  rmSync(path.join(home, 'state', id, 'pushed.json'), { force: true });
  assert.equal(await lookForPush(deps, id, { assumeMoved: true }), true);
  assert.equal(readApproval(stories, id)?.via, 'push');
});

test('the timer approves a pushed story with no board build, and not one whose branch has an open PR', async () => {
  const { home, repo, id, head, stories } = world();
  push(repo, head);
  const open = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
    checkBranch: async () => ({
      state: 'open',
      number: 7,
      url: 'u',
      head_oid: head,
      merged_at: null,
    }),
  });
  open.kickBranch('acme/widgets', 'feature', repo, Date.now());
  await open.idle();
  open.kickPushes(Date.now());
  await open.idle();
  assert.equal(readApproval(stories, id), null);
  const review = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
    home,
  });
  review.kickPushes(Date.now());
  await review.idle();
  assert.equal(readApproval(stories, id)?.via, 'push');
});

test('kickLocal looks for a push of an unapproved story too (an open board)', async () => {
  const { id, repo, head, stories } = world();
  push(repo, head);
  const review = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
  });
  const now = Date.now();
  review.kickLocal(localEntries(stories, { now }), now);
  await review.idle();
  assert.equal(readApproval(stories, id)?.via, 'push');
});

test('a board build leaves a branch with an open PR alone (the PR story is the one a push approves)', async () => {
  const { home, repo, id, head, stories } = world();
  push(repo, head);
  const review = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
    home,
    checkBranch: async () => ({
      state: 'open',
      number: 7,
      url: 'u',
      head_oid: head,
      merged_at: null,
    }),
  });
  review.kickBranch('acme/widgets', 'feature', repo, Date.now());
  await review.idle();
  const now = Date.now();
  review.kickLocal(localEntries(stories, { now }), now);
  await review.idle();
  assert.equal(readApproval(stories, id), null);
  assert.equal(readPushed(home, id)?.oid, null);
});

// ---- the default branch merged on top ----

/** An approved-shaped branch: `feature` (told) and main moving on, then main merged into feature. */
function merged(edit?: (repo: string) => void) {
  const fixture = world();
  git(fixture.repo, 'checkout', '-q', 'main');
  commitFile(fixture.repo, 'other.txt', 'other\n', 'main moves');
  git(fixture.repo, 'checkout', '-q', 'feature');
  git(fixture.repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  edit?.(fixture.repo);
  return { ...fixture, tip: git(fixture.repo, 'rev-parse', 'feature') };
}

test('a plain merge of main on top is recognised, a merge plus a commit or a code edit is not', () => {
  const plain = merged();
  assert.ok(isPlainMergeOn(plain.repo, plain.head, plain.tip));
  const extra = merged((repo) => commitFile(repo, 'extra.txt', 'x\n', 'one more'));
  assert.ok(!isPlainMergeOn(extra.repo, extra.head, extra.tip));
  const edited = merged((repo) => {
    writeFileSync(path.join(repo, 'lib/two.js'), 'export const two = 3;\n');
    git(repo, 'commit', '-q', '--amend', '-a', '--no-edit');
  });
  assert.ok(!isPlainMergeOn(edited.repo, edited.head, git(edited.repo, 'rev-parse', 'feature')));
});

/** A story approved at its told head, then main merged into the branch (and `edit` done on top); the approval after one background check. */
async function approvedThenMerged(edit?: (repo: string) => void) {
  const fixture = world();
  approveAtHead(
    fixture.deps,
    {
      id: fixture.id,
      ref: { story: fixture.id, kind: 'local', title: 't', repo: null },
      branch: 'feature',
      checkout: fixture.repo,
      base: 'main',
      headOid: fixture.head,
      baseOid: git(fixture.repo, 'rev-parse', 'main'),
    },
    { id: fixture.id, repo: null, branch: 'feature' },
  );
  git(fixture.repo, 'checkout', '-q', 'main');
  commitFile(fixture.repo, 'other.txt', 'other\n', 'main moves');
  git(fixture.repo, 'checkout', '-q', 'feature');
  git(fixture.repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  edit?.(fixture.repo);
  const tip = git(fixture.repo, 'rev-parse', 'feature');
  const review = new AutoReview(fixture.stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
  });
  const now = Date.now();
  review.kickLocal(localEntries(fixture.stories, { now }), now);
  await review.idle();
  return { tip, head: fixture.head, after: readApproval(fixture.stories, fixture.id) };
}

test('merging main on an approved branch keeps the approval at the merge', async () => {
  const { tip, head, after } = await approvedThenMerged();
  assert.equal(after?.head_oid, tip);
  assert.equal(after?.carried?.via, 'merge');
  assert.equal(after?.carried?.from, head);
  assert.ok(!after?.lapsed);
});

test('a merge of main plus a commit, or a code edit in the merge, lapses the approval', async () => {
  const extra = await approvedThenMerged((repo) =>
    commitFile(repo, 'extra.txt', 'x\n', 'one more'),
  );
  assert.equal(extra.after?.lapsed, true);
  const edited = await approvedThenMerged((repo) => {
    writeFileSync(path.join(repo, 'lib/two.js'), 'export const two = 3;\n');
    git(repo, 'commit', '-q', '--amend', '-a', '--no-edit');
  });
  assert.equal(edited.after?.lapsed, true);
});

test('a branch that merged main and was pushed is approved at the merge tip', async () => {
  const { deps, id, repo, head, tip, stories } = merged();
  push(repo, tip);
  assert.equal(await lookForPush(deps, id), true);
  const approval = readApproval(stories, id);
  assert.equal(approval?.head_oid, tip);
  assert.equal(approval?.via, 'push');
  assert.equal(approval?.carried?.from, head);
  assert.equal(approval?.carried?.via, 'merge');
});

// ---- what counts as a push ----

/** A commit on `feature` past the told head, with the branch put back at the told head (what a teammate's or the site's commit is to this checkout). */
function pastHead({ repo, head }: { repo: string; head: string }) {
  const extra = commitFile(repo, 'past.txt', 'p\n', 'past the head');
  git(repo, 'reset', '-q', '--hard', head);
  return extra;
}

test('a branch already on origin is not approved when someone else moves origin past it', async () => {
  const world1 = world({ pushedBefore: true });
  const extra = pastHead(world1);
  push(world1.repo, extra);
  assert.equal(await lookForPush(world1.deps, world1.id), false);
  assert.equal(readApproval(world1.stories, world1.id), null);
  assert.equal(readPushed(world1.home, world1.id)?.oid, extra);
});

test('an undone push approval is not given again when origin moves past the head', async () => {
  const fixture = world();
  push(fixture.repo, fixture.head);
  assert.equal(await lookForPush(fixture.deps, fixture.id), true);
  clearApproval(fixture.stories, fixture.id);
  push(fixture.repo, pastHead(fixture));
  assert.equal(await lookForPush(fixture.deps, fixture.id), false);
  assert.equal(readApproval(fixture.stories, fixture.id), null);
});

test('a push made while the story was approved is not counted again after an undo', async () => {
  const { deps, id, repo, head, stories } = world();
  approveAtHead(
    deps,
    {
      id,
      ref: { story: id, kind: 'local', title: 't', repo: null },
      branch: 'feature',
      checkout: repo,
      base: 'main',
      headOid: head,
      baseOid: null,
    },
    { id, repo: null, branch: 'feature' },
  );
  push(repo, head);
  clearApproval(stories, id);
  rememberOrigin(deps, id);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
});

test('a fetch that brings the head approves nothing and moves the baseline', async () => {
  const { deps, id, repo, head, home, stories } = world();
  fetched(repo, head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
  assert.equal(readPushed(home, id)?.oid, head);
});

test('a ref with no reflog approves nothing', async () => {
  const { deps, id, repo, head, stories } = world();
  git(repo, '-c', 'core.logAllRefUpdates=false', 'update-ref', 'refs/remotes/origin/feature', head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
});

test('a git that fails reading the ref leaves the baseline, so the next good read is not a push', async () => {
  const { deps, id, repo, home, head, stories } = world({ pushedBefore: true });
  const away = `${repo}-away`;
  renameSync(repo, away);
  assert.equal(await lookForPush(deps, id), false);
  renameSync(away, repo);
  assert.equal(readPushed(home, id)?.oid, head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
});

test('a baseline whose oid is neither a string nor null counts as none', () => {
  const { home, id } = world();
  writeJson(path.join(home, 'state', id, 'pushed.json'), { oid: 5, at: 'x' });
  assert.equal(readPushed(home, id), null);
});

test('git trouble judging a merge on top leaves the baseline for the next look', async () => {
  const { deps, id, repo, home, stories } = world();
  const metaFile = path.join(stories.dirOf(id) as string, 'meta.json');
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  writeJson(metaFile, { ...meta, told_head_oid: '1'.repeat(40) });
  push(repo, git(repo, 'rev-parse', 'feature'));
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readPushed(home, id)?.oid, null);
  assert.equal(readApproval(stories, id), null);
});

test('a pass over the listed stories reads no story folder per story, and runs each look through the fork gate', async () => {
  const { id, repo, head, home, stories } = world();
  let runs = 0;
  const gate = {
    run: <T>(start: () => Promise<T>) => {
      runs += 1;
      return start();
    },
  };
  const gets: string[] = [];
  const get = stories.get.bind(stories);
  stories.get = (one: string) => {
    gets.push(one);
    return get(one);
  };
  const review = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
    home,
    gate,
  });
  const now = Date.now();
  review.kickPushes(now);
  await review.idle();
  assert.equal(runs, 1);
  assert.deepEqual(gets, []);
  push(repo, head);
  review.kickPushes(now + 60_000);
  await review.idle();
  assert.equal(readApproval(stories, id)?.via, 'push');
});

test('the timer leaves a marked story with no approval alone', async () => {
  const { id, repo, head, stories } = world();
  push(repo, head);
  markStoryReviewed(stories, id);
  let runs = 0;
  const gate = {
    run: <T>(start: () => Promise<T>) => {
      runs += 1;
      return start();
    },
  };
  const review = new AutoReview(stories, async () => ({ merged: false, why: null }), {
    cacheMs: 0,
    gate,
  });
  review.kickPushes(Date.now());
  await review.idle();
  assert.equal(runs, 0);
});

// ---- a plain merge is a merge git itself would make ----

/** `feature` with main merged in with no commit made, so `edit` changes the merge's tree, then committed. */
function mergedWith(edit: (repo: string) => void, { behind = false } = {}) {
  const fixture = world();
  const { repo } = fixture;
  git(repo, 'checkout', '-q', 'main');
  commitFile(repo, 'other.txt', 'other\n', 'main moves');
  if (behind) {
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
    git(repo, 'reset', '-q', '--hard', fixture.base);
  }
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'merge', '-q', '--no-ff', '--no-commit', behind ? 'origin/main' : 'main');
  edit(repo);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'merge main');
  return { ...fixture, tip: git(repo, 'rev-parse', 'feature') };
}

test('a merge whose tree is not what git merges is not plain: reordered lines, a mode change, a replaced binary file', () => {
  const reorder = mergedWith((repo) => writeFileSync(path.join(repo, 'one.txt'), 'B\na\nc\nd\n'));
  assert.ok(!isPlainMergeOn(reorder.repo, reorder.head, reorder.tip));
  const mode = mergedWith((repo) => chmodSync(path.join(repo, 'one.txt'), 0o755));
  assert.ok(!isPlainMergeOn(mode.repo, mode.head, mode.tip));
  const binary = mergedWith((repo) =>
    writeFileSync(path.join(repo, 'one.txt'), Buffer.from([0, 1, 2, 3])),
  );
  assert.ok(!isPlainMergeOn(binary.repo, binary.head, binary.tip));
  const untouched = mergedWith(() => undefined);
  assert.ok(isPlainMergeOn(untouched.repo, untouched.head, untouched.tip));
});

test('a merge of origin/main is plain while local main is behind it', () => {
  const stale = mergedWith(() => undefined, { behind: true });
  assert.ok(isPlainMergeOn(stale.repo, stale.head, stale.tip));
});

test('an octopus merge, or a merge of a branch that is not the default one, is not plain', () => {
  const octopus = world();
  const { repo, head } = octopus;
  git(repo, 'branch', 'side1', octopus.base);
  git(repo, 'checkout', '-q', 'side1');
  commitFile(repo, 's1.txt', '1\n', 's1');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'branch', 'side2', octopus.base);
  git(repo, 'checkout', '-q', 'side2');
  commitFile(repo, 's2.txt', '2\n', 's2');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'octopus', 'side1', 'side2');
  assert.ok(!isPlainMergeOn(repo, head, git(repo, 'rev-parse', 'feature')));
  const other = world();
  git(other.repo, 'checkout', '-q', '-b', 'topic', other.base);
  commitFile(other.repo, 't.txt', 't\n', 'topic');
  git(other.repo, 'checkout', '-q', 'feature');
  git(other.repo, 'merge', '-q', '--no-ff', '-m', 'merge topic', 'topic');
  assert.ok(!isPlainMergeOn(other.repo, other.head, git(other.repo, 'rev-parse', 'feature')));
});

/** The card on `feature` linked to the story, then renamed to `renamed` the way `backlog branch` does. */
function renamedWorld(pushedAsRenamed: boolean) {
  const told = world();
  const store = new BacklogStore(told.home);
  const item = store.add({ title: 'x', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feature', repo: 'acme/widgets', by: 'b' });
  store.link(item.id, { story: told.id });
  if (pushedAsRenamed) {
    git(told.repo, 'update-ref', '-m', 'update by push', 'refs/remotes/origin/renamed', told.head);
  }
  git(told.repo, 'branch', '-m', 'feature', 'renamed');
  moveBranch(told.home, item.id, 'renamed');
  return told;
}

test('a move to a branch already on origin approves nothing', async () => {
  const { deps, id, head, stories, home } = renamedWorld(true);
  assert.equal(readPushed(home, id)?.oid, head);
  assert.equal(await lookForPush(deps, id), false);
  assert.equal(readApproval(stories, id), null);
});

test('a move to a branch not on origin takes a null baseline, and a push of the head approves', async () => {
  const { deps, id, repo, head, stories, home } = renamedWorld(false);
  assert.equal(readPushed(home, id)?.oid, null);
  git(repo, 'update-ref', '-m', 'update by push', 'refs/remotes/origin/renamed', head);
  assert.equal(await lookForPush(deps, id), true);
  assert.equal(readApproval(stories, id)?.head_oid, head);
});
