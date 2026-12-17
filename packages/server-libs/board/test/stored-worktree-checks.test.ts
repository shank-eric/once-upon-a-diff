// Stored worktree paths (ADR-29): the keeper never stores a main checkout (W1), readers ignore a stored path that is not a
// linked worktree of the card's repo (W2), and Clean up clears the path from the open cards that stored the folder it removed (W3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { startedLinks } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { cardHomes } from '../src/stages/homes.ts';
import { worktreeSection } from '../src/stages/worktrees.ts';
import { worktreeOn } from '../src/stages/learned-work.ts';
import { cleanWorktree } from '../src/worktrees/worktree-clean.ts';
import { WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { WorktreeFacts } from '../src/worktrees/worktrees.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { BuildContext, Work } from '../src/stages/types.ts';

const REPO = 'acme/widgets';
const NOW = Date.parse('2026-11-23T15:00:00Z');
const store = () => new BacklogStore(tmp('stored-wt'));

// W1, the keeper: the first entry of a worktree list is the main checkout
test('worktreeOn (the keeper) takes a linked worktree on the branch and never the main checkout', async () => {
  const gone = path.join(tmp('keeper-gone'), 'removed');
  const here = tmp('keeper-here');
  const lists = new Map([
    [
      '/d/widgets',
      [
        { path: '/d/widgets', branch: 'feat/x' },
        { path: '/d/widgets-worktrees/x', branch: 'feat/y' },
      ],
    ],
    [
      '/d/other',
      [
        { path: '/d/other', branch: 'main' },
        { path: here, branch: 'feat/x' },
      ],
    ],
  ]);
  const ctx = {
    nowMs: NOW,
    facts: { git: { worktreesOf: async (cwd: string) => lists.get(cwd) ?? [] } },
  } as unknown as BuildContext;
  assert.equal(await worktreeOn(ctx, ['/d/widgets'], 'feat/x'), null);
  assert.equal(await worktreeOn(ctx, ['/d/widgets', '/d/other'], 'feat/x'), here);
  lists.set('/d/gone', [
    { path: '/d/gone', branch: 'main' },
    { path: gone, branch: 'feat/x' },
  ]);
  assert.equal(
    await worktreeOn(ctx, ['/d/gone'], 'feat/x'),
    null,
    'a removed folder is not stored',
  );
});

// W2, startedLinks
const linkFacts = (list: { path: string; branch: string | null; main?: boolean }[]) =>
  ({ worktrees: new Map([[REPO, list]]), sessions: [], agents: [], merged: () => null }) as never;

test('startedLinks: a stored path that is the main checkout is not the card’s, and a renamed linked worktree still is', () => {
  const backlog = store();
  const item = backlog.add({ title: 'moved', repo: REPO, branch: 'feat/old-name' });
  backlog.start(item.id, { branch: 'feat/old-name', repo: REPO });
  backlog.link(item.id, { worktree: '/d/widgets' });
  const main = { path: '/d/widgets', branch: 'develop', main: true };
  assert.deepEqual(startedLinks(backlog.items()[0], linkFacts([main]))?.worktrees, []);
  backlog.link(item.id, { worktree: '/d/widgets-worktrees/moved' });
  const renamed = { path: '/d/widgets-worktrees/moved', branch: 'feat/new-name' };
  assert.deepEqual(startedLinks(backlog.items()[0], linkFacts([main, renamed]))?.worktrees, [
    { path: '/d/widgets-worktrees/moved', name: 'moved' },
  ]);
});

test('startedLinks: a stored path the list does not have, or no list at all, links nothing and does not fail', () => {
  const backlog = store();
  const item = backlog.add({ title: 'gone', repo: REPO, branch: 'feat/x' });
  backlog.start(item.id, { branch: 'feat/x', repo: REPO });
  backlog.link(item.id, { worktree: '/d/widgets-worktrees/gone' });
  assert.deepEqual(startedLinks(backlog.items()[0], linkFacts([]))?.worktrees, []);
  assert.deepEqual(
    startedLinks(backlog.items()[0], {
      worktrees: new Map(),
      sessions: [],
      agents: [],
      merged: () => null,
    })?.worktrees,
    [],
  );
});

// W2, ownCard (the worktrees section)
const treeAt = (dir: string, over: Partial<WorktreeFacts> = {}): WorktreeFacts =>
  ({
    path: dir,
    main: `${dir}-main`,
    mainBranch: 'main',
    repo: REPO,
    branch: 'feat/renamed',
    head: 'abc',
    detached: false,
    locked: false,
    lastCommitMs: NOW,
    created: NOW,
    unmoved: false,
    modified: 0,
    untracked: 0,
    statusHead: 'abc',
    statusAt: NOW,
    unpushed: 0,
    sizeKb: 1,
    sizeAt: NOW,
    defaultBranch: 'main',
    merged: false,
    superseded: false,
    onRemote: false,
    reachable: true,
    ignored: [],
    ...over,
  }) as WorktreeFacts;

const workCard = (id: string, branch: string): BoardCard =>
  ({
    id,
    kind: 'work',
    repo: REPO,
    branch,
    pr: null,
    story: null,
    sessions: [],
    agents: [],
  }) as unknown as BoardCard;

/** The section of one scanned tree against one stored card whose work is `card`; returns where the tree went. */
function placed(tree: WorktreeFacts, stored: { repo?: string; worktree: string }, scanned = true) {
  const backlog = store();
  const item = backlog.add({
    title: 'wt',
    repo: stored.repo ?? REPO,
    branch: 'feat/old',
    worktree: stored.worktree,
  });
  const mine = workCard('pr:1', 'feat/old');
  const work = {
    key: 'pr:1',
    repo: REPO,
    card: item.id,
    branch: null,
    sessions: [],
  } as unknown as Work;
  const section = worktreeSection({
    scanner: {
      kick: () => {},
      read: () => ({
        items: scanned ? [tree] : [],
        scanning: !scanned,
        finished: scanned ? NOW : null,
        prunable: [],
      }),
    } as never,
    seenCheckouts: [],
    review: { kickBranch: () => {}, branchPr: () => undefined } as unknown as PrWatcher,
    cards: [mine],
    live: [],
    sessionViews: new Map(),
    agents: [],
    keepBranches: [],
    nowMs: NOW,
    stored: backlog.items(),
    homes: cardHomes(new Map([[work.key, work]]), [mine], new Map()),
  });
  return { onCard: mine.worktrees?.length ?? 0, loose: section.items.length };
}

test('worktreeSection: a linked worktree on a renamed branch stays its card’s', () => {
  const dir = tmp('own-linked');
  assert.deepEqual(placed(treeAt(dir), { worktree: dir }), { onCard: 1, loose: 0 });
});

test('worktreeSection: a stored path that is a repo’s main checkout is not the card’s', () => {
  const dir = tmp('own-main');
  assert.deepEqual(placed(treeAt(dir, { main: dir, branch: 'develop' }), { worktree: dir }), {
    onCard: 0,
    loose: 1,
  });
});

test('worktreeSection: a stored path that is a worktree of another repo is not the card’s', () => {
  const dir = tmp('own-other-repo');
  assert.deepEqual(placed(treeAt(dir, { repo: 'acme/other' }), { worktree: dir }), {
    onCard: 0,
    loose: 1,
  });
});

test('worktreeSection: a newer card of another repo that stored the path does not hide the older card of the right repo', () => {
  const dir = tmp('own-two');
  const backlog = store();
  const right = backlog.add({ title: 'right', repo: REPO, branch: 'feat/old', worktree: dir });
  const wrong = backlog.add({
    title: 'wrong',
    repo: 'acme/other',
    branch: 'feat/x',
    worktree: dir,
  });
  const cardFor = (id: string, repo: string, branch: string) =>
    ({ ...workCard(`pr:${id}`, branch), repo }) as BoardCard;
  const cards = [cardFor('1', REPO, 'feat/old'), cardFor('2', 'acme/other', 'feat/x')];
  const works = new Map(
    [right, wrong].map((item, index) => [
      `pr:${index + 1}`,
      {
        key: `pr:${index + 1}`,
        repo: cards[index].repo,
        card: item.id,
        branch: null,
        sessions: [],
      } as unknown as Work,
    ]),
  );
  worktreeSection({
    scanner: {
      kick: () => {},
      read: () => ({ items: [treeAt(dir)], scanning: false, finished: NOW, prunable: [] }),
    } as never,
    seenCheckouts: [],
    review: { kickBranch: () => {}, branchPr: () => undefined } as unknown as PrWatcher,
    cards,
    live: [],
    sessionViews: new Map(),
    agents: [],
    keepBranches: [],
    nowMs: NOW,
    stored: backlog.items(),
    homes: cardHomes(works, cards, new Map()),
  });
  assert.equal(cards[0].worktrees?.length, 1);
  assert.equal(cards[1].worktrees?.length ?? 0, 0);
});

test('worktreeSection: a scan that has not answered changes nothing on the card', () => {
  assert.deepEqual(placed(treeAt('/d/none'), { worktree: '/d/none' }, false), {
    onCard: 0,
    loose: 0,
  });
});

// W3
const LATER = () => Date.now() + 2 * 3600 * 1000;

async function cleanedWorld() {
  const repo = worktreeFixture();
  const dir = repo.add('done-work');
  repo.commit(dir, 'done work');
  git(repo.main, 'merge', '-q', '--ff-only', 'done-work');
  const scanner = new WorktreeScanner({ home: tmp('ws-home'), dirs: () => [] });
  scanner.kick([repo.main]);
  await scanner.idle();
  const backlog = new BacklogStore(tmp('clean-cards'));
  const clean = () =>
    cleanWorktree({
      scanner,
      dir,
      ack: [],
      contextOf: async () => ({ inUse: [], pr: { number: null, state: 'none' as const } }),
      keepBranches: [],
      home: tmp('clean-home'),
      now: LATER,
      backlog,
    });
  return { repo, dir, backlog, clean };
}

const worktreeOf = (backlog: BacklogStore, id: string) =>
  backlog.items().find((one) => one.id === id)?.worktree;

test('Clean up clears the path from the open cards that stored the removed folder, and only those', async () => {
  const { dir, backlog, clean } = await cleanedWorld();
  const open = backlog.add({ title: 'open', repo: REPO, branch: 'done-work', worktree: dir });
  const started = backlog.add({ title: 'started', repo: REPO, branch: 'done-work', worktree: dir });
  backlog.start(started.id, { branch: 'done-work', repo: REPO });
  const landed = backlog.add({ title: 'landed', repo: REPO, branch: 'old', worktree: dir });
  backlog.done(landed.id, {});
  const elsewhere = backlog.add({
    title: 'else',
    repo: REPO,
    branch: 'x',
    worktree: path.join(dir, '..', 'other'),
  });
  await clean();
  assert.ok(!existsSync(dir));
  assert.equal(worktreeOf(backlog, open.id), null);
  assert.equal(worktreeOf(backlog, started.id), null);
  assert.equal(worktreeOf(backlog, landed.id), dir, 'a landed card keeps its history');
  assert.equal(worktreeOf(backlog, elsewhere.id), path.join(dir, '..', 'other'));
});

test('a refused Clean up leaves the cards’ paths alone', async () => {
  const { repo, dir, backlog, clean } = await cleanedWorld();
  const card = backlog.add({ title: 'open', repo: REPO, branch: 'done-work', worktree: dir });
  repo.commit(dir, 'more work', 2);
  await assert.rejects(clean());
  assert.equal(worktreeOf(backlog, card.id), dir);
});

test('a backlog read error after the folder is removed does not fail Clean up', async () => {
  const { dir, backlog, clean } = await cleanedWorld();
  backlog.items = () => {
    throw new Error('backlog unreadable');
  };
  await clean();
  assert.ok(!existsSync(dir));
});
