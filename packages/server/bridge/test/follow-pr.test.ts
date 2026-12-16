/*
 * A local story follows its branch onto the PR (core's followPr, called by the watcher's hook). Needs the real parts: the
 * watcher's `kickLocal` (its two passes: the branch's PR is learned, then the follow runs in the background), real git repos
 * (the told range and the PR's head are compared by git), and the publish path that writes the PR's story under a home. No
 * bridge starts and nothing is spawned: the branch check and the PR's facts are stand-ins.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { git, localRepo, tmp, writeJson, githubStory } from './helpers.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import { localEntries } from '@once-upon-a-diff/core/features/review/story-lists';
import { updateReviewRecord } from '@once-upon-a-diff/core/features/review/review-record';
import { followPr } from '@once-upon-a-diff/core/orchestration/bridge/follow-pr';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import type { BranchPr } from '@once-upon-a-diff/core/features/review/github-checks';
import { indexStory } from '@once-upon-a-diff/stories/placement';

const PR_STORY = 'acme-widgets-7';
const DAY = 24 * 60 * 60 * 1000;
const CHAPTERS = {
  title: 'Two commits',
  chapters: [
    { title: 'C', narrative: 'Told.', files: ['one.txt', 'lib/two.js', 'gone.txt'], refs: [] },
  ],
};

const info = (over: Partial<PrInfo> = {}): PrInfo =>
  ({
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    title: 'Add widgets',
    state: 'open',
    branch: 'feature',
    author: 'dependabot',
    ...over,
  }) as PrInfo;

/** A story told over `feature` (two commits over main), approved when `approvedAgoDays` is given, with something read. */
async function world(
  approvedAgoDays?: number,
  { lapsed = false, plan = CHAPTERS as object, cacheMs = 0 } = {},
) {
  const home = tmp('home');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('sessions') });
  const { repo, base } = localRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(repo, 'branch', 'main', base);
  const chapters = path.join(tmp('ch'), 'chapters.json');
  writeJson(chapters, plan);
  const { id } = createLocalStory({ home, repo, base: 'main', head: 'feature', chapters });
  const store = new StoryStore({ home });
  const told = git(repo, 'rev-parse', 'HEAD');
  const approvedAt = new Date(Date.now() - (approvedAgoDays ?? 0) * DAY).toISOString();
  if (approvedAgoDays !== undefined) {
    updateReviewRecord(store, id, (record) => {
      record.mark = { at: approvedAt, by: 'pr', head_oid: told };
      record.approval = {
        at: approvedAt,
        head_oid: told,
        base_oid: base,
        ...(lapsed ? { lapsed: true } : {}),
      };
    });
  }
  store.writeState(id, 'read.json', { c1: { head_sha: told, at: approvedAt, reason: 'time' } });
  store.writeState(id, 'position.json', {
    step: 0,
    url: 'http://127.0.0.1:1/local/x/',
    at: approvedAt,
  });
  let pr: BranchPr | null = null;
  let facts: PrInfo | null = info();
  const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
    cacheMs,
    checkBranch: async () => pr,
  });
  review.followPr = (entry, found) =>
    followPr({ stories: store, home, info: () => facts }, entry, found);
  /** the PR is at `head` from now on; two passes (learn the branch's PR, follow it), each waited out */
  const pass = async (head: string | null = told, state: PrInfo | null = info()) => {
    pr = head ? { number: 7, state: 'open', merged_at: null, head_oid: head } : null;
    facts = state;
    for (let round = 0; round < 2; round += 1) {
      const now = Date.now() + round;
      review.kickLocal(localEntries(store, { now }), now);
      await review.idle();
    }
  };
  return { repo, id, store, told, base, approvedAt, pass, home, review, chapters };
}

const published = (store: StoryStore) => store.find('acme/widgets', 7);
/** the commit the PR's story says it was told from */
const toldFrom = (store: StoryStore) => readMeta(store.dirOf(PR_STORY) as string).head_oid;

test('a branch pushed as it was told: the story is the PR’s, reads and the approval carried, the local one retired', async () => {
  const { id, store, told, approvedAt, pass } = await world(1);
  await pass();
  const story = published(store);
  assert.equal(story?.id, PR_STORY);
  assert.equal(toldFrom(store), told);
  // the approval is the reviewer's own mark on the PR story, at the approval's time; the local one has none left
  assert.deepEqual(readReviewRecord(store, PR_STORY)?.mark, { at: approvedAt, by: 'manual' });
  assert.equal(readApproval(store, id), null);
  const local = readReviewRecord(store, id)?.mark;
  assert.equal(local?.by, 'pr');
  assert.equal(local?.head_oid, told);
  assert.deepEqual(Object.keys(store.readState(PR_STORY, 'read.json', {}) ?? {}), []);
  assert.deepEqual(Object.keys(store.readState(`pr-acme-widgets-7`, 'read.json', {}) ?? {}), [
    'c1',
  ]);
  const position = store.readState<Record<string, unknown>>(PR_STORY, 'position.json', {});
  assert.equal(position?.step, 0);
  assert.equal('url' in (position ?? {}), false);
  // the local story is where it was
  assert.ok(store.dirOf(id));
});

test('a branch rebased onto a moved base, a lapsed approval: the same patches follow, the lapsed approval is carried', async () => {
  const { repo, id, store, told, approvedAt, pass } = await world(1, { lapsed: true });
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'main moves');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const tip = git(repo, 'rev-parse', 'HEAD');
  assert.notEqual(tip, told);
  await pass(tip);
  assert.equal(toldFrom(store), tip);
  assert.equal(readReviewRecord(store, PR_STORY)?.mark?.at, approvedAt);
  assert.equal(readReviewRecord(store, id)?.approval, undefined);
});

test('an unapproved story follows too: the pr mark does not retire it with no PR story', async () => {
  const { id, store, told, pass } = await world();
  await pass();
  assert.equal(toldFrom(store), told);
  assert.equal(readReviewRecord(store, PR_STORY), null, 'no approval, no mark carried');
  assert.equal(readReviewRecord(store, id)?.mark?.by, 'pr');
});

test('an approval older than a week is not carried, the story still follows', async () => {
  const { store, pass } = await world(8);
  await pass();
  assert.ok(published(store));
  assert.equal(readReviewRecord(store, PR_STORY), null);
});

test('a PR that changes a file the story was not told over is not followed', async () => {
  const { repo, id, store, told, pass } = await world(1);
  writeFileSync(path.join(repo, 'one.txt'), 'a\nB\nc\nd\ne\n');
  git(repo, 'commit', '-q', '-am', 'one more change');
  await pass(git(repo, 'rev-parse', 'HEAD'));
  assert.equal(published(store), null);
  assert.equal(
    readApproval(store, id)?.head_oid,
    told,
    'the local story and its approval stay as they were',
  );
});

test('a PR that has a story already keeps it', async () => {
  const { id, store, pass } = await world(1);
  githubStory(path.join(store.home, PR_STORY), { meta: { pr_title: 'Told on its own' } });
  indexStory(store.home, PR_STORY, path.join(store.home, PR_STORY));
  await pass();
  assert.equal(toldFrom(store), undefined, 'the story told on its own is untouched');
  assert.equal(readMeta(store.dirOf(PR_STORY) as string).pr_title, 'Told on its own');
  assert.ok(readApproval(store, id));
});

test('a closed PR, or one the watcher has no facts for, is not followed', async () => {
  const { store, pass } = await world(1);
  await pass(undefined, info({ state: 'closed' }));
  await pass(undefined, null);
  assert.equal(published(store), null);
});

test('a second pass publishes nothing more', async () => {
  const { store, pass } = await world(1);
  await pass();
  const first = published(store)?.version;
  await pass();
  assert.equal(published(store)?.version, first);
});

/** the PR's story as published: its chapters.json */
const chaptersOf = (store: StoryStore) =>
  JSON.parse(readFileSync(path.join(store.dirOf(PR_STORY) as string, 'chapters.json'), 'utf8'));

/** the story's told head moves to `head` (what an Update retell does: the approval stays at the commit it was given for) */
function retold(store: StoryStore, id: string, head: string): void {
  const dir = store.dirOf(id) as string;
  const meta = readMeta(dir);
  writeJsonAtomic(path.join(dir, 'meta.json'), { ...meta, told_head_oid: head, head_oid: head });
}

test('an approval lapsed over an earlier commit, then retold over new code, is not carried', async () => {
  const { repo, id, store, pass } = await world(1, { lapsed: true });
  writeFileSync(path.join(repo, 'one.txt'), 'a\nB\nc\nd\ne\n');
  git(repo, 'commit', '-q', '-am', 'a code change after the approval');
  const tip = git(repo, 'rev-parse', 'HEAD');
  retold(store, id, tip);
  await pass(tip);
  assert.equal(toldFrom(store), tip, 'the story follows');
  assert.equal(
    readReviewRecord(store, PR_STORY),
    null,
    'the approval of the earlier commit is not the PR story’s reviewed mark',
  );
});

test('a story you unmarked by hand does not follow', async () => {
  const { id, store, pass } = await world(1);
  updateReviewRecord(store, id, (record) => {
    record.mark = { at: null, by: 'manual' };
  });
  await pass();
  assert.equal(published(store), null);
  assert.equal(readReviewRecord(store, id)?.mark?.at, null);
});

test('carried reads name the PR’s head, not the commit from before the rebase; a read at another commit is left behind', async () => {
  const { repo, id, store, told, approvedAt, pass } = await world(1);
  store.writeState(id, 'read.json', {
    c1: {
      head_sha: told,
      story_head: told,
      base_sha: 'b'.repeat(40),
      at: approvedAt,
      reason: 'time',
    },
    c2: { head_sha: 'd'.repeat(40), story_head: told, at: approvedAt, reason: 'time' },
  });
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'main moves');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const tip = git(repo, 'rev-parse', 'HEAD');
  await pass(tip);
  const reads = store.readState<Record<string, Record<string, unknown>>>(
    'pr-acme-widgets-7',
    'read.json',
    {},
  );
  assert.deepEqual(Object.keys(reads ?? {}), ['c1']);
  assert.equal(reads?.c1.head_sha, tip);
  assert.equal(reads?.c1.story_head, tip);
  assert.equal('base_sha' in (reads?.c1 ?? {}), false);
});

test('a rebase that moves a hunk: the chapters’ refs follow it onto the PR’s diff', async () => {
  const plan = {
    title: 'Two commits',
    chapters: [
      {
        title: 'C',
        narrative: 'Told.',
        files: ['one.txt', 'lib/two.js', 'gone.txt'],
        refs: [{ id: 'r1', path: 'one.txt', side: 'R', start: 2, end: 2 }],
      },
    ],
  };
  const { repo, store, told, pass } = await world(1, { plan });
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'one.txt'), 'z\na\nb\nc\n');
  git(repo, 'commit', '-q', '-am', 'main prepends a line');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const tip = git(repo, 'rev-parse', 'HEAD');
  assert.notEqual(tip, told);
  await pass(tip);
  const ref = chaptersOf(store).chapters[0].refs.find((one: { id: string }) => one.id === 'r1');
  assert.equal(ref.start, 3, 'B is the third line of one.txt now');
  assert.equal(ref.end, 3);
});

test('a PR the story cannot follow yet is not retired with the pr mark meanwhile', async () => {
  // asked a few minutes apart, as the watcher is: the passes between asks are where the pr mark came from
  const { repo, id, store, pass } = await world(undefined, { cacheMs: 5 * 60 * 1000 });
  writeFileSync(path.join(repo, 'one.txt'), 'a\nB\nc\nd\ne\n');
  git(repo, 'commit', '-q', '-am', 'a change the story was not told over');
  const tip = git(repo, 'rev-parse', 'HEAD');
  await pass(tip);
  await pass(tip);
  await pass(tip);
  assert.equal(published(store), null);
  assert.equal(readReviewRecord(store, id), null, 'no pr mark: the story waits to be told again');
});

test('two local stories on one branch: the newest one’s chapters are the PR’s', async () => {
  const { repo, id, store, home, pass } = await world(1);
  const plan = path.join(tmp('ch'), 'chapters.json');
  writeJson(plan, { ...CHAPTERS, title: 'Newer telling' });
  const newer = createLocalStory({
    home,
    repo,
    base: 'main',
    head: 'feature',
    chapters: plan,
    id: 'newer-telling',
  });
  assert.notEqual(newer.id, id);
  await pass();
  assert.equal(chaptersOf(store).title, 'Newer telling');
  assert.equal(readReviewRecord(store, newer.id)?.mark?.by, 'pr');
});

test('a follow that stopped after publishing finishes on the next pass: the state is carried, then the local story retired', async () => {
  const { id, store, approvedAt, pass } = await world(1);
  const write = store.writeState.bind(store);
  let failed = false;
  store.writeState = (key: string, name: string, value: unknown) => {
    if (!failed && key.startsWith('pr-') && name === 'read.json') {
      failed = true;
      throw new Error('stopped');
    }
    write(key, name, value);
  };
  await pass();
  assert.ok(published(store), 'the story is published');
  assert.ok(readApproval(store, id), 'the local story is not retired yet');
  assert.equal(readReviewRecord(store, PR_STORY), null);
  await pass();
  assert.deepEqual(readReviewRecord(store, PR_STORY)?.mark, { at: approvedAt, by: 'manual' });
  assert.deepEqual(Object.keys(store.readState('pr-acme-widgets-7', 'read.json', {}) ?? {}), [
    'c1',
  ]);
  assert.equal(readApproval(store, id), null);
  assert.equal(readReviewRecord(store, id)?.mark?.by, 'pr');
});

/** the local story names a stored card, as `once-upon local` records it */
function cardOnLocal(home: string, store: StoryStore, id: string): string {
  const card = new BacklogStore(home).add({ title: 'A', repo: 'acme/widgets' });
  const file = path.join(store.dirOf(id) as string, 'meta.json');
  writeJsonAtomic(file, { ...JSON.parse(readFileSync(file, 'utf8')), card: card.id });
  return card.id;
}

test('the PR story the follow publishes records the local story’s card', async () => {
  const { id, store, home, pass } = await world(1);
  const card = cardOnLocal(home, store, id);
  await pass();
  assert.equal(readMeta(store.dirOf(PR_STORY) as string).card, card);
});

test('a follow that stopped before the card was recorded records it when it finishes', async () => {
  const { id, store, home, pass } = await world(1);
  const card = cardOnLocal(home, store, id);
  const write = store.writeState.bind(store);
  let failed = false;
  store.writeState = (key: string, name: string, value: unknown) => {
    if (!failed && key.startsWith('pr-') && name === 'read.json') {
      failed = true;
      throw new Error('stopped');
    }
    write(key, name, value);
  };
  await pass();
  const file = path.join(store.dirOf(PR_STORY) as string, 'meta.json');
  const { card: _recorded, ...unrecorded } = JSON.parse(readFileSync(file, 'utf8'));
  writeJsonAtomic(file, unrecorded);
  await pass();
  assert.equal(readMeta(store.dirOf(PR_STORY) as string).card, card);
});

/** a story for the PR's id that stories.json does not name, in the home or in the checkout's .once-upon */
for (const where of ['home', 'checkout']) {
  test(`a PR story in the ${where} that stories.json does not name is never published over or beside; the follow retries`, async () => {
    const { repo, id, store, home, pass } = await world(1);
    const dir =
      where === 'home' ? path.join(home, PR_STORY) : path.join(repo, '.once-upon', PR_STORY);
    writeJson(path.join(dir, 'chapters.json'), { title: 'Hand edited', chapters: [] });
    writeJson(path.join(dir, 'meta.json'), { kind: 'github', repo: 'acme/widgets', number: 7 });
    await pass();
    assert.equal(published(store), null);
    assert.equal(
      JSON.parse(readFileSync(path.join(dir, 'chapters.json'), 'utf8')).title,
      'Hand edited',
    );
    assert.ok(
      !existsSync(
        where === 'home' ? path.join(repo, '.once-upon', PR_STORY) : path.join(home, PR_STORY),
      ),
    );
    assert.equal(readReviewRecord(store, id)?.mark?.by === 'manual', false);
  });
}
