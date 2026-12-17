import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  tmp,
  git,
  githubStory,
  startBridge,
  runCli,
  localRepo,
  writeJson,
  TOKEN,
} from './helpers.ts';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { createLocalStory } from '@once-upon-a-diff/stories/local/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { recordOnCard } from '@once-upon-a-diff/state/test/board-fixtures';
import { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { BranchCheck } from '@once-upon-a-diff/core/features/review/github-checks';
import { APPROVED_DAYS, approvalOf, forgetTips } from '@once-upon-a-diff/stories/story-state';
import { REVIEW_FILE, readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { localEntries, localStories } from '@once-upon-a-diff/core/features/review/story-lists';
import { columnOf } from '@once-upon-a-diff/board/columns/index';
import { boardKey, pageKey, viewKey } from '@once-upon-a-diff/state/records/page-links/page-key';
import type { Printable } from '@once-upon-a-diff/cli/output';
import type { BoardData, StoryData } from '@once-upon-a-diff/contracts/types';
import { indexStory } from '@once-upon-a-diff/stories/placement';

/** A local story on a real checkout, and a bridge serving it. */
async function setup(options: { checkBranch?: BranchCheck; head?: string } = {}) {
  const home = tmp('home');
  const { repo, base } = localRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  const chapters = path.join(tmp('ch'), 'chapters.json');
  writeJson(chapters, {
    title: 'Two commits',
    chapters: [
      {
        refs: [],
        title: 'Chapter 1',
        narrative: 'Told.',
        files: ['one.txt', 'lib/two.js', 'gone.txt'],
      },
    ],
  });
  const { id } = createLocalStory({ home, repo, base, head: options.head ?? 'HEAD', chapters });
  recordOnCard(home, id, 'acme/widgets', 'feature');
  const bridge = await startBridge({ home, checkBranch: options.checkBranch });
  const head = () => git(repo, 'rev-parse', 'HEAD');
  const post = (key: string, url: string, body: unknown) =>
    bridge.call<{ error?: string; approved?: { at: string; head_oid: string } | null }>(
      'POST',
      url,
      body,
      { Authorization: `Bearer ${key}` },
    );
  const events = () =>
    new Inbox(home)
      .all()
      .filter((entry) => (entry as { type: string }).type === 'approved') as unknown as {
      story: string;
      head_sha: string;
      branch: string;
    }[];
  return { home, repo, id, bridge, head, post, events, store: new StoryStore({ home }) };
}

/** A story told over the `feature` branch (pinned to its two commits), with the base commit it was told from. */
async function setupMoved() {
  const world = await setup({ head: 'feature' });
  return { ...world, base: git(world.repo, 'rev-parse', 'HEAD~2') };
}

const commit = (repo: string, name: string) => {
  writeFileSync(path.join(repo, name), `${name}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', name);
};

test('Approve is refused while a chapter is still being written, and the board shows the story as writing', async () => {
  const { id, home, bridge, head, post, events } = await setup();
  try {
    const file = path.join(new StoryStore({ home }).dirOf(id) as string, 'chapters.json');
    writeJson(file, {
      title: 'Two commits',
      chapters: [
        { title: 'Chapter 1', narrative: 'Told.', files: ['one.txt'] },
        { title: 'Chapter 2', files: ['two.txt'] },
      ],
    });
    const refused = await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, {
      head_sha: head(),
    });
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.body.error || '', /still being written/);
    assert.equal(events().length, 0);
    assert.equal(localStories(new StoryStore({ home }))[0].unwritten, 1);

    writeJson(file, {
      title: 'Two commits',
      chapters: [
        { title: 'Chapter 1', narrative: 'Told.', files: ['one.txt'] },
        { title: 'Chapter 2', narrative: 'Told.', files: ['two.txt'] },
      ],
    });
    const ok = await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(localStories(new StoryStore({ home }))[0].unwritten, undefined);
  } finally {
    await bridge.close();
  }
});

test('Approve records the head, marks the story reviewed, tells a listener once, and refuses a stale head', async () => {
  const { id, bridge, head, post, events, store, repo } = await setup();
  try {
    const url = `/api/stories/${id}/approve`;
    const stale = await post(pageKey(TOKEN, id), url, { head_sha: 'a'.repeat(40) });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(events().length, 0);

    const first = await post(pageKey(TOKEN, id), url, { head_sha: head() });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.approved?.head_oid, head());
    const record = readReviewRecord(store, id);
    assert.equal(record?.approval?.head_oid, head());
    assert.equal(record?.mark, undefined, 'the approval is the whole record: no mark of its own');
    assert.equal(
      localStories(store)[0].reviewed_by,
      'approved',
      'shown as reviewed by the approval',
    );
    assert.equal(events().length, 1);
    assert.equal(events()[0].head_sha, head());
    assert.equal(events()[0].branch, 'feature');

    await post(pageKey(TOKEN, id), url, { head_sha: head() });
    assert.equal(events().length, 1, 'a second click at the same head is not another event');

    const data = (
      await bridge.call<StoryData>('GET', `/api/stories/${id}`, undefined, {
        Authorization: `Bearer ${pageKey(TOKEN, id)}`,
      })
    ).body;
    assert.equal(data.local?.approved?.head_oid, head());

    // a new commit: the page's head moves, so the approval no longer counts
    commit(repo, 'three.txt');
    const moved = await post(pageKey(TOKEN, id), url, { head_sha: head() });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(events().length, 2, 'approving the new head is a new event');
  } finally {
    await bridge.close();
  }
});

test('Unapprove takes back the mark approving wrote, but not one made by hand', async () => {
  const { id, bridge, head, post, store } = await setup();
  try {
    const url = `/api/stories/${id}/approve`;
    await post(pageKey(TOKEN, id), url, { head_sha: head() });
    const off = await post(pageKey(TOKEN, id), url, { approved: false });
    assert.equal(off.body.approved, null);
    assert.equal(
      store.readState(id, REVIEW_FILE, null),
      null,
      'no record left, so the background checks can still call it done',
    );
    assert.equal(localStories(store)[0].reviewed_at, null, 'back in Ready');
    assert.equal(approvalOf(store, id, head()), null);

    // marked reviewed by hand first: approving keeps that mark, and so does unapproving
    store.writeState(id, REVIEW_FILE, { mark: { at: '2026-10-28T12:00:00.000Z', by: 'manual' } });
    await post(pageKey(TOKEN, id), url, { head_sha: head() });
    assert.equal(readReviewRecord(store, id)?.mark?.by, 'manual');
    assert.equal(
      localStories(store)[0].reviewed_by,
      'manual',
      'the hand mark shows, not `approved`',
    );
    await post(pageKey(TOKEN, id), url, { approved: false });
    assert.equal(readReviewRecord(store, id)?.mark?.at, '2026-10-28T12:00:00.000Z');

    // marked by hand while approved: the mark survives the undo too
    await post(pageKey(TOKEN, id), url, { head_sha: head() });
    store.writeState(id, REVIEW_FILE, {
      ...readReviewRecord(store, id),
      mark: { at: '2026-10-29T12:00:00.000Z', by: 'manual' },
    });
    await post(pageKey(TOKEN, id), url, { approved: false });
    assert.equal(readReviewRecord(store, id)?.mark?.at, '2026-10-29T12:00:00.000Z');
  } finally {
    await bridge.close();
  }
});

test('only the full page key approves: not the read-only key, the board key, another story, or a PR story', async () => {
  const { home, id, bridge, head, post, events } = await setup();
  try {
    const url = `/api/stories/${id}/approve`;
    githubStory(path.join(home, 'other')); // another story that exists, so its key is a good key out of place
    indexStory(home, 'other', path.join(home, 'other'));
    for (const key of [viewKey(TOKEN, id), boardKey(TOKEN), pageKey(TOKEN, 'other')]) {
      const refused = await post(key, url, { head_sha: head() });
      assert.equal(refused.status, 403, refused.text);
    }
    assert.equal(events().length, 0);
    const missing = await post(pageKey(TOKEN, 'nope'), '/api/stories/nope/approve', {
      head_sha: head(),
    });
    assert.equal(missing.status, 404);
    githubStory(path.join(home, 'acme-widgets-7'));
    indexStory(home, 'acme-widgets-7', path.join(home, 'acme-widgets-7'));
    const pr = await bridge.call('POST', '/api/stories/acme-widgets-7/approve', { head_sha: 'x' });
    assert.equal(pr.status, 400, 'a PR story is approved on GitHub');
  } finally {
    await bridge.close();
  }
});

test('an approval counts only for its head and for APPROVED_DAYS, and the background check clears it when the branch moves', async () => {
  const { home, id, bridge, head, post, repo, store } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const now = Date.now();
    const [entry] = localEntries(store, { now });
    assert.equal(entry.story.approved_head, head());
    assert.ok(entry.story.reviewed_at);
    assert.equal(
      localEntries(store, { now: now + (APPROVED_DAYS + 1) * 24 * 3600 * 1000 })[0].story
        .approved_at,
      null,
      'a week on',
    );

    const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
      cacheMs: 0,
    });
    review.kickLocal(localEntries(store, { now }), now);
    await review.idle();
    assert.equal(localStories(store, { now })[0].approved_head, head(), 'same head: kept');

    commit(repo, 'four.txt');
    review.kickLocal(localEntries(store, { now }), now + 1000);
    await review.idle();
    assert.equal(
      readReviewRecord(store, id)?.approval?.lapsed,
      true,
      'lapsed: it counts for nothing, and only a fixer’s commit on the card can carry it',
    );
    const after = localStories(store, { now })[0];
    assert.equal(after.approved_at, null);
    assert.equal(after.reviewed_at, null, 'the mark approving wrote went with it: back in Ready');
    void home;
  } finally {
    await bridge.close();
  }
});

test('an approved local story with no PR is Ready to ship, and any of working, a PR or a new head moves it', () => {
  const none = { sessions: [], agents: [], pr: null };
  const story = {
    reviewed: true,
    manualReviewedAt: null,
    unread: false,
    local: true,
    approved: true,
  };
  assert.equal(columnOf({ ...none, story }), 'ship');
  assert.equal(columnOf({ ...none, story: { ...story, unread: true } }), 'ship');
  assert.equal(columnOf({ ...none, sessions: [{ status: 'working' }], story }), 'working');
  // a check's mark (reviewed) takes an unapproved local story out of Ready; with none it waits there
  assert.equal(columnOf({ ...none, story: { ...story, approved: false } }), 'idle');
  assert.equal(
    columnOf({ ...none, story: { ...story, approved: false, reviewed: false } }),
    'ready',
  );
  // not a local story: approved means nothing to a PR story
  assert.equal(columnOf({ ...none, story: { ...story, local: false } }), 'idle');
});

test('the board shows an approved local story in Ready to ship with its time, and drops it when the head moves', async () => {
  const { id, bridge, head, post, repo } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const board = async () =>
      (
        await bridge.call<BoardData>('GET', '/api/board', undefined, {
          Authorization: `Bearer ${boardKey(TOKEN)}`,
        })
      ).body.lanes
        .flatMap((lane) => lane.cards)
        .find((card) => card.story?.id === id);
    const card = await board();
    assert.equal(card?.column, 'ship');
    assert.ok(card?.story?.approved_at);
    commit(repo, 'five.txt');
    await bridge.call('GET', `/api/stories/${id}/version`, undefined, {
      Authorization: `Bearer ${pageKey(TOKEN, id)}`,
    }); // a page polling the story remakes its diff at the new head
    // a moved tip rebuilds the board in the background; the last board is served until it lands
    await waitFor(async () => (await board())?.column === 'ready', {
      label: 'the board to drop the card from Ready to ship',
    });
    assert.equal((await board())?.column, 'ready');
  } finally {
    await bridge.close();
  }
});

test('a story told over a branch the branch has left: the page and the board both drop the approval at once, without a page refreshing the story', async () => {
  const { id, bridge, head, post, repo, store } = await setup({ head: 'feature' });
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const page = async () =>
      (
        await bridge.call<StoryData>('GET', `/api/stories/${id}`, undefined, {
          Authorization: `Bearer ${pageKey(TOKEN, id)}`,
        })
      ).body.local?.approved;
    assert.equal((await page())?.head_oid, head());
    assert.ok(localEntries(store)[0].story.approved_at);
    git(repo, 'commit', '-q', '--allow-empty', '--amend', '-m', 'amended by someone');
    await new Promise((resolve) => setTimeout(resolve, 2100)); // where the branch is stays known 2 s
    assert.equal(await page(), null, 'the page');
    forgetTips();
    assert.equal(localEntries(store)[0].story.approved_at, null, 'the board');
  } finally {
    await bridge.close();
  }
});

test('approving a story whose branch was rebased since it was told records the tip, so it does not lapse', async () => {
  const { id, bridge, head, post, repo, store, base } = await setupMoved();
  try {
    const told = head();
    // a rebase onto another unlanded branch: the same patches over a new base
    git(repo, 'branch', 'other', base);
    git(repo, 'checkout', '-q', 'other');
    commit(repo, 'other.txt');
    git(repo, 'checkout', '-q', 'feature');
    git(repo, 'rebase', 'other');
    const tip = head();
    assert.notEqual(tip, told);
    const url = `/api/stories/${id}/approve`;
    const approved = await post(pageKey(TOKEN, id), url, { head_sha: told });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.approved?.head_oid, tip);
    assert.equal(readReviewRecord(store, id)?.approval?.carried?.from, told);
    await new Promise((resolve) => setTimeout(resolve, 2100)); // where the branch is stays known 2 s
    forgetTips();
    assert.ok(localEntries(store)[0].story.approved_at, 'still approved against the tip');
    const page = (
      await bridge.call<StoryData>('GET', `/api/stories/${id}`, undefined, {
        Authorization: `Bearer ${pageKey(TOKEN, id)}`,
      })
    ).body.local?.approved;
    assert.equal(page?.head_oid, tip, 'the page agrees');
  } finally {
    await bridge.close();
  }
});

test('approving a story whose branch moved by anything but a rebase is refused as stale', async () => {
  const { id, bridge, head, post, repo, store, events } = await setupMoved();
  try {
    const told = head();
    commit(repo, 'three.txt');
    const refused = await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, {
      head_sha: told,
    });
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.body.error || '', /rebuild the story/);
    assert.equal(readReviewRecord(store, id)?.approval, undefined);
    assert.equal(events().length, 0);
  } finally {
    await bridge.close();
  }
});

test('approving a story whose branch was amended with the same subject but other content is refused as stale', async () => {
  const { id, bridge, head, post, repo, store, events } = await setupMoved();
  try {
    const told = head();
    writeFileSync(path.join(repo, 'secret.txt'), 'secret\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '--amend', '--no-edit');
    assert.notEqual(head(), told);
    const refused = await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, {
      head_sha: told,
    });
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.body.error || '', /rebuild the story/);
    assert.equal(readReviewRecord(store, id)?.approval, undefined);
    assert.equal(events().length, 0);
  } finally {
    await bridge.close();
  }
});

test('once-upon approve approves at the current head, tells a story listener only, and --undo clears it', async () => {
  const { home, id, bridge, head, store, repo } = await setup();
  try {
    writeJson(path.join(home, 'config.json'), { port: 1 });
    writeFileSync(path.join(home, 'token'), `${TOKEN}\n`, { mode: 0o600 });
    const done = await runCli(home, ['approve', id]);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /approved at/);
    assert.equal(approvalOf(store, id, head())?.head_oid, head());
    assert.match((await runCli(home, ['approve', id])).stdout, /already approved/);

    // the story's listener hears it, and a repo listener leaves it to that one
    const wait = (...args: string[]) =>
      runCli(home, ['wait', ...args, '--type', 'approved', '--timeout', '1', '--json']);
    const types = (out: string) =>
      out
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as Printable).type);
    // a first wait starts from now, so ask once to set the cursor, then approve a new head
    await wait('--story', id, '--consumer', `story-${id}`);
    commit(repo, 'six.txt');
    assert.equal((await runCli(home, ['approve', id])).code, 0);
    const heard = await wait('--story', id, '--consumer', `story-${id}`);
    assert.deepEqual(types(heard.stdout), ['approved']);
    assert.match(
      // (--no-auto-stop: an approved story's wait would otherwise stop with its notice)
      (
        await runCli(home, [
          'wait',
          '--story',
          id,
          '--consumer',
          'x',
          '--no-auto-stop',
          '--timeout',
          '1',
        ])
      ).stdout,
      /^$/,
      'a wait with no cursor yet starts from now',
    );

    const undone = await runCli(home, ['approve', id, '--undo']);
    assert.match(undone.stdout, /approval cleared/);
    assert.equal(readReviewRecord(store, id)?.approval, undefined);
    assert.notEqual((await runCli(home, ['approve', 'nope'])).code, 0);
  } finally {
    await bridge.close();
  }
});

test('approve --undo writes no review.json, and says so when there was no approval to clear', async () => {
  const { home, id, bridge, store } = await setup();
  try {
    writeJson(path.join(home, 'config.json'), { port: 1 });
    writeFileSync(path.join(home, 'token'), `${TOKEN}\n`, { mode: 0o600 });
    const undone = await runCli(home, ['approve', id, '--undo']);
    assert.equal(undone.code, 0, undone.stderr);
    assert.match(undone.stdout, /has no approval to clear/);
    assert.equal(store.readState(id, REVIEW_FILE, null), null);

    // the background check ended the approval of a shipped story and marked it `pr`: --undo leaves that mark alone
    store.writeState(id, REVIEW_FILE, { mark: { at: new Date().toISOString(), by: 'pr' } });
    const again = await runCli(home, ['approve', id, '--undo']);
    assert.match(again.stdout, /has no approval to clear/);
    assert.equal(readReviewRecord(store, id)?.mark?.by, 'pr');

    // an approval that is there is cleared, and nothing is written in its place
    store.writeState(id, REVIEW_FILE, null);
    assert.equal((await runCli(home, ['approve', id])).code, 0);
    assert.equal(localStories(store)[0].reviewed_by, 'approved');
    assert.match((await runCli(home, ['approve', id, '--undo'])).stdout, /approval cleared/);
    assert.equal(readReviewRecord(store, id), null);
  } finally {
    await bridge.close();
  }
});

const squashed =
  (head: () => string): BranchCheck =>
  async () => ({
    number: 7001,
    state: 'merged',
    merged_at: new Date().toISOString(),
    head_oid: head(),
  });

test('a squash-merged PR ships an approved story, which the default branch never contains', async () => {
  const { id, bridge, head, post, store } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const now = Date.now();
    const run = async (check: BranchCheck) => {
      const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
        cacheMs: 0,
        checkBranch: check,
      });
      review.kickLocal(localEntries(store, { now }), now); // asks GitHub
      await review.idle();
      review.kickLocal(localEntries(store, { now }), now + 1);
      await review.idle();
    };
    // a merged PR that stopped short of the approved head shipped something else
    await run(async () => ({
      number: 7001,
      state: 'merged',
      merged_at: new Date(now).toISOString(),
      head_oid: '0'.repeat(40),
    }));
    assert.equal(approvalOf(store, id, head())?.head_oid, head(), 'still approved');
    await run(async () => ({ number: 7001, state: 'open', merged_at: null }));
    assert.equal(approvalOf(store, id, head())?.head_oid, head(), 'an open PR leaves it');
    await run(squashed(head));
    assert.equal(readReviewRecord(store, id)?.approval, undefined, 'cleared');
    const after = localStories(store, { now })[0];
    assert.equal(after.approved_at, null);
    assert.equal(after.reviewed_by, 'pr');
  } finally {
    await bridge.close();
  }
});

test('a PR squash-merged after GitHub added a commit ships the approved story: its head is among the PR’s commits', async () => {
  const { id, bridge, head, post, store } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const now = Date.now();
    const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
      cacheMs: 0,
      checkBranch: async () => ({
        number: 7001,
        state: 'merged',
        merged_at: new Date(now).toISOString(),
        head_oid: '0'.repeat(40),
        shipped: [head()],
      }),
    });
    review.kickLocal(localEntries(store, { now }), now);
    await review.idle();
    review.kickLocal(localEntries(store, { now }), now + 1);
    await review.idle();
    assert.equal(readReviewRecord(store, id)?.approval, undefined, 'cleared');
  } finally {
    await bridge.close();
  }
});

test('approve --undo on a squash-merged story does not strand it in Ready: the PR check still finds it done', async () => {
  const { id, bridge, head, post, store } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { approved: false });
    const now = Date.now();
    assert.equal(localStories(store, { now })[0].reviewed_at, null, 'back in Ready');
    const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
      cacheMs: 0,
      checkBranch: squashed(head),
    });
    review.kickLocal(localEntries(store, { now }), now);
    await review.idle();
    review.kickLocal(localEntries(store, { now }), now + 1);
    await review.idle();
    assert.equal(localStories(store, { now })[0].reviewed_by, 'pr');
    // an unmark by hand before approving comes back with the unapprove
    store.writeState(id, REVIEW_FILE, { mark: { at: null, by: 'manual' } });
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { approved: false });
    assert.deepEqual(readReviewRecord(store, id)?.mark, { at: null, by: 'manual' });
  } finally {
    await bridge.close();
  }
});

test('the card of an approved story whose PR was squash-merged is linked to that PR, so it leaves Ready to ship', async () => {
  const { id, bridge, head, post } = await setup({ checkBranch: squashed(() => head()) });
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const card = async () =>
      (
        await bridge.call<BoardData>('GET', '/api/board', undefined, {
          Authorization: `Bearer ${boardKey(TOKEN)}`,
        })
      ).body.lanes
        .flatMap((lane) => lane.cards)
        .find((one) => one.story?.id === id || one.pr?.number === 7001);
    assert.equal((await card())?.column, 'ship', 'before GitHub has answered');
    // the answer lands in a background rebuild; the last board is served until then
    const linked = await waitFor(
      async () => {
        const one = await card();
        return one?.pr?.number === 7001 && one.column === 'done' ? one : null;
      },
      { label: 'the card to link to the squash-merged PR' },
    );
    assert.equal(linked?.pr?.number, 7001);
    assert.equal(linked?.pr?.state, 'merged');
    assert.equal(linked?.column, 'done');
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.equal((await card())?.story?.approved_at ?? null, null, 'and the approval is gone');
  } finally {
    await bridge.close();
  }
});

test('a merged PR is taken for an approved story by its head alone, so a deleted branch still ships it', async () => {
  const { id, bridge, head, post, store } = await setup();
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const now = Date.now();
    // what ghBranchCheck does once the caller names the story's heads: the branch need not exist
    const review = new AutoReview(store, async () => ({ merged: false, why: null }), {
      cacheMs: 0,
      checkBranch: async (_repo, _branch, _checkout, heads = []) =>
        heads.includes(head())
          ? {
              number: 7001,
              state: 'merged',
              merged_at: new Date(now).toISOString(),
              head_oid: head(),
            }
          : null,
    });
    review.kickLocal(localEntries(store, { now }), now);
    await review.idle();
    review.kickLocal(localEntries(store, { now }), now + 1);
    await review.idle();
    assert.equal(readReviewRecord(store, id)?.approval, undefined);
    assert.equal(localStories(store, { now })[0].reviewed_by, 'pr');
  } finally {
    await bridge.close();
  }
});

test('a branch that went on after an older PR merged keeps the approved story on the board, in Ready to ship', async () => {
  const { id, bridge, head, post } = await setup({
    checkBranch: async () => ({
      number: 6000,
      state: 'merged',
      merged_at: '2026-10-01T00:00:00Z',
      head_oid: '0'.repeat(40),
    }),
  });
  try {
    await post(pageKey(TOKEN, id), `/api/stories/${id}/approve`, { head_sha: head() });
    const card = async () =>
      (
        await bridge.call<BoardData>('GET', '/api/board', undefined, {
          Authorization: `Bearer ${boardKey(TOKEN)}`,
        })
      ).body.lanes
        .flatMap((lane) => lane.cards)
        .find((one) => one.story?.id === id);
    await card();
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const after = await card();
    assert.equal(after?.column, 'ship');
    assert.equal(after?.pr, null, 'the old PR is not this story’s');
  } finally {
    await bridge.close();
  }
});
