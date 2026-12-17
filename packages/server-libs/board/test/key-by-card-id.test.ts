import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore, backlogCards } from '@once-upon-a-diff/state/queues/backlog/index';
import { findWorkCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { startedLinks } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { WorktreeFacts, WorktreeScanner } from '../src/worktrees/worktrees.ts';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { assignCards, branchOfWork } from '../src/stages/works.ts';
import {
  cardHomes,
  homeOf,
  homesOf,
  NO_HOMES,
  ridingHomeOf,
  storedCardOf,
} from '../src/stages/homes.ts';
import { keepWorkWorking, markLandedWorks } from '../src/stages/backlog.ts';
import { worktreeSection } from '../src/stages/worktrees.ts';
import type { PrWatcher } from '../src/stages/pr-watcher.ts';
import type { Work } from '../src/stages/types.ts';

// ADR-29, key by card id: a stored card is joined to its work, sessions and worktree by its id; the branch name is the first-learn lookup.
const REPO = 'acme/widgets';
const NOW = Date.parse('2026-11-23T15:00:00Z');

const store = () => new BacklogStore(tmp('key-by-card'));
const work = (over: Partial<Work>): Work => ({
  key: 'w',
  repo: REPO,
  number: null,
  branch: null,
  story: null,
  local: null,
  mergedAt: null,
  title: null,
  built: false,
  sessions: [],
  ...over,
});
const review = { info: () => null } as unknown as PrWatcher;
const workCard = (id: string, over: Partial<BoardCard> = {}): BoardCard =>
  ({
    id,
    kind: 'work',
    repo: REPO,
    branch: null,
    pr: null,
    story: null,
    sessions: [],
    agents: [],
    ...over,
  }) as unknown as BoardCard;

test('findWorkCard: by PR number, then story, then session; never by branch; open before landed', () => {
  const backlog = store();
  const old = backlog.add({ title: 'old', repo: REPO, branch: 'feat/x', source: 'pr', pr: 5 });
  backlog.done(old.id, { mergedAt: new Date(NOW - 3600_000).toISOString() });
  const fresh = backlog.add({ title: 'fresh', repo: REPO, branch: 'feat/x' });
  const items = backlog.items();
  assert.equal(
    findWorkCard(items, { repo: REPO, number: 9 }),
    undefined,
    'a reused branch is no join',
  );
  assert.equal(
    findWorkCard(items, { repo: REPO, number: 5 })?.id,
    old.id,
    'a landed card by its number',
  );
  assert.equal(findWorkCard(items, { repo: 'acme/other', number: 5 }), undefined);
  backlog.link(fresh.id, { pr: 9 });
  assert.equal(findWorkCard(backlog.items(), { repo: REPO, number: 9 })?.id, fresh.id);
});

test('findWorkCard: a story or a session the card recorded joins it, the open card before a landed one', () => {
  const backlog = store();
  const landed = backlog.add({
    title: 'landed',
    repo: REPO,
    branch: 'feat/x',
    story: 's1',
    session: 'sess-1',
  });
  backlog.done(landed.id);
  const open = backlog.add({
    title: 'open',
    repo: REPO,
    branch: 'feat/y',
    story: 's1',
    session: 'sess-1',
  });
  const dropped = backlog.add({ title: 'dropped', repo: REPO, story: 's2' });
  backlog.drop(dropped.id);
  const items = backlog.items();
  assert.equal(findWorkCard(items, { repo: REPO, number: null, story: 's1' })?.id, open.id);
  assert.equal(
    findWorkCard(items, { repo: REPO, number: null, session: 'sess-1', branch: 'feat/y' })?.id,
    open.id,
  );
  assert.equal(findWorkCard(items, { repo: REPO, number: null, story: 's2' }), undefined);
  assert.equal(findWorkCard(items, { repo: REPO, number: 7, story: 's1' })?.id, open.id);
});

test('findWorkCard: a session joins only an open card of the repo with no other PR, whose branch is empty or the work’s', () => {
  const backlog = store();
  const earlier = backlog.add({
    title: 'earlier work',
    repo: REPO,
    branch: 'feat/a',
    session: 'sess-1',
  });
  const items = () => backlog.items();
  const onB = { repo: REPO, number: 9, session: 'sess-1', branch: 'feat/b' };
  assert.equal(
    findWorkCard(items(), onB),
    undefined,
    'the session moved on: its card on feat/a stays there',
  );
  assert.equal(findWorkCard(items(), { ...onB, branch: 'feat/a' })?.id, earlier.id);
  assert.equal(findWorkCard(items(), { ...onB, repo: 'acme/other', branch: 'feat/a' }), undefined);
  const unbranched = backlog.add({ title: 'new', repo: REPO, session: 'sess-2' });
  assert.equal(findWorkCard(items(), { ...onB, session: 'sess-2' })?.id, unbranched.id);
  const ofPr = backlog.add({ title: 'pr', repo: REPO, session: 'sess-3', pr: 5 });
  assert.equal(
    findWorkCard(items(), { ...onB, session: 'sess-3', branch: null }),
    undefined,
    'another PR’s card',
  );
  assert.equal(findWorkCard(items(), { repo: REPO, number: 5, session: 'sess-3' })?.id, ofPr.id);
  const landed = backlog.add({ title: 'landed', repo: REPO, session: 'sess-4' });
  backlog.done(landed.id);
  assert.equal(
    findWorkCard(items(), { ...onB, session: 'sess-4' }),
    undefined,
    'a landed card is no session’s',
  );
});

test('findWorkCard: the PR number wins first (landed included); then open cards by story, session and attach; a landed card’s story last', () => {
  const backlog = store();
  const landedPr = backlog.add({
    title: 'landed pr',
    repo: REPO,
    branch: 'feat/x',
    source: 'pr',
    pr: 9,
  });
  backlog.done(landedPr.id);
  const attached = backlog.add({ title: 'attached', repo: REPO });
  backlog.start(attached.id, { branch: 'feat/x', repo: REPO });
  assert.equal(
    findWorkCard(backlog.items(), { repo: REPO, number: 9, branch: 'feat/x' })?.id,
    landedPr.id,
    'a landed card holding the PR beats an open card attached to the branch',
  );
  const landedStory = backlog.add({
    title: 'landed story',
    repo: REPO,
    branch: 'feat/x',
    story: 'local-x',
  });
  backlog.done(landedStory.id);
  assert.equal(
    findWorkCard(backlog.items(), { repo: REPO, number: null, story: 'local-x', branch: 'feat/x' })
      ?.id,
    attached.id,
    'an open card attached to the branch beats a landed card’s story',
  );
  assert.equal(
    findWorkCard(backlog.items(), {
      repo: REPO,
      number: null,
      story: 'local-x',
      branch: 'feat/other',
    })?.id,
    landedStory.id,
    'with no open card, the landed card’s story',
  );
});

test('assignCards: a PR whose head was renamed is on the card that holds its number, and a second call keeps the first answer', () => {
  const backlog = store();
  const card = backlog.add({ title: 'renamed', repo: REPO, branch: 'feat/old-name' });
  backlog.start(card.id, { branch: 'feat/old-name', repo: REPO });
  backlog.link(card.id, { pr: 12 });
  const renamed = work({ key: 'pr', number: 12, branch: 'feat/new-name' });
  const other = work({ key: 'other', number: 13, branch: 'feat/old-name' });
  const works = new Map([
    [renamed.key, renamed],
    [other.key, other],
  ]);
  assignCards(works, backlog.items(), review);
  assert.equal(renamed.card, card.id);
  assert.equal(other.card, undefined, 'another PR on the old branch name is not that card’s');
  renamed.card = 'bl_pinned';
  assignCards(works, backlog.items(), review);
  assert.equal(renamed.card, 'bl_pinned');
});

test('assignCards: a landed card on a reused branch is not revived, a bare branch is no join, an open attach is', () => {
  const backlog = store();
  const landed = backlog.add({ title: 'old', repo: REPO, branch: 'feat/x' });
  backlog.start(landed.id, { branch: 'feat/x', repo: REPO });
  backlog.done(landed.id);
  backlog.add({ title: 'bare', repo: REPO, branch: 'feat/z' });
  const attached = backlog.add({ title: 'new', repo: REPO });
  backlog.start(attached.id, { branch: 'feat/y', repo: REPO });
  const reused = work({ key: 'a', number: 9, branch: 'feat/x' });
  const bare = work({ key: 'b', number: 10, branch: 'feat/z' });
  const onAttach = work({ key: 'c', number: 11, branch: 'feat/y' });
  assignCards(
    new Map([
      [reused.key, reused],
      [bare.key, bare],
      [onAttach.key, onAttach],
    ]),
    backlog.items(),
    review,
  );
  assert.equal(reused.card, undefined);
  assert.equal(bare.card, undefined);
  assert.equal(onAttach.card, attached.id);
});

test('branchOfWork: its own branch, then GitHub’s head, then the one its stored card recorded', () => {
  const answered = { info: () => ({ branch: 'feat/head' }) } as unknown as PrWatcher;
  const cold = work({ number: 4, recordedBranch: 'feat/recorded' });
  assert.equal(branchOfWork(review, cold), 'feat/recorded', 'GitHub has not answered');
  assert.equal(branchOfWork(answered, cold), 'feat/head', 'an answer wins over the record');
  assert.equal(
    branchOfWork(answered, work({ branch: 'feat/own', recordedBranch: 'x' })),
    'feat/own',
  );
});

test('assignCards: a work of a local story, or of a session, is on the card that recorded it', () => {
  const backlog = store();
  const storyCard = backlog.add({ title: 'story', repo: REPO, story: 'local-1' });
  const sessionCard = backlog.add({ title: 'session', repo: REPO, session: 'sess-9' });
  const local = work({ key: 'l', local: { id: 'local-1' } as Work['local'] });
  const sessioned = work({
    key: 's',
    sessions: [{ card: { id: 'sess-9' } }] as unknown as Work['sessions'],
  });
  assignCards(
    new Map([
      [local.key, local],
      [sessioned.key, sessioned],
    ]),
    backlog.items(),
    review,
  );
  assert.equal(local.card, storyCard.id);
  assert.equal(sessioned.card, sessionCard.id);
});

test('homeOf: the card’s home by id first, its recorded attach second, no branch name third; a home the build dropped is not returned', () => {
  const onNew = workCard('pr:12', {
    branch: 'feat/new-name',
    pr: { number: 12 } as BoardCard['pr'],
  });
  const onOld = workCard('branch:old', { branch: 'feat/old-name' });
  const placed = work({ key: 'pr:12', card: 'bl_a', number: 12 });
  const homes = cardHomes(new Map([[placed.key, placed]]), [onNew, onOld], new Map());
  const attached = { repo: REPO, branch: 'feat/old-name', at: 'x' };
  const unattached = { attached: null, pr: null, repo: REPO, branch: 'feat/old-name' };
  assert.equal(
    homeOf(homes, 'bl_a', { attached, pr: null }, [onNew, onOld]),
    onNew,
    'by id, not by the stored branch',
  );
  assert.equal(
    homeOf(homes, 'bl_b', { attached, pr: null }, [onNew, onOld]),
    onOld,
    'no home: its recorded attach',
  );
  assert.equal(
    homeOf(homes, 'bl_b', unattached, [onNew, onOld]),
    undefined,
    'no home and no attach: its branch name is not matched',
  );
  assert.equal(
    homeOf(homes, 'bl_b', { attached, pr: 99 }, [onNew, onOld]),
    undefined,
    'a PR that is not on the board sits on nothing, not on the attach’s branch',
  );
  assert.equal(
    homeOf(homes, 'bl_a', { attached, pr: null }, [onOld]),
    onOld,
    'a home no longer on the board is not used: the attach is',
  );
  assert.equal(homeOf(homes, 'bl_a', unattached, [onOld]), undefined);
  assert.equal(homeOf(NO_HOMES, 'bl_a', { attached, pr: null }, [onNew]), undefined);
});

test('storedCardOf: the card’s own home, else the open card whose recorded attach puts it there, so its runs are its own in the build before the keeper links it', () => {
  const backlog = store();
  const item = backlog.add({ title: 'attached', repo: REPO, branch: 'feat/x' });
  backlog.start(item.id, { branch: 'feat/x', repo: REPO });
  const bare = backlog.add({ title: 'bare', repo: REPO, branch: 'feat/x' });
  const onX = workCard('branch:x', { branch: 'feat/x' });
  const items = backlog.items();
  assert.equal(storedCardOf(NO_HOMES, onX, { items, cards: [onX] }), item.id);
  assert.notEqual(storedCardOf(NO_HOMES, onX, { items, cards: [onX] }), bare.id);
  assert.equal(storedCardOf(NO_HOMES, onX), undefined, 'no stored cards given: none');
  const homed = cardHomes(
    new Map([['branch:x', work({ key: 'branch:x', card: bare.id })]]),
    [onX],
    new Map(),
  );
  assert.equal(storedCardOf(homed, onX, { items, cards: [onX] }), bare.id, 'the work’s own first');
});

test('a started item rides on its home when its stored branch names no work card (a renamed head)', () => {
  const backlog = store();
  const item = backlog.add({ title: 'renamed', repo: REPO, branch: 'feat/old-name' });
  backlog.start(item.id, { branch: 'feat/old-name', repo: REPO });
  const onNew = workCard('pr:12', { branch: 'feat/new-name' });
  const placed = work({ key: 'pr:12', card: item.id });
  const homes = cardHomes(new Map([[placed.key, placed]]), [onNew], new Map());
  const shown = backlogCards(backlog.items(), [onNew], NOW, {
    links: new Map(),
    views: new Map(),
    phases: new Map(),
    homeOf: (one) => homeOf(homes, one.id, one, [onNew]),
  });
  assert.deepEqual(shown, [], 'no card of its own');
  assert.deepEqual(onNew.from_backlog, [{ id: item.id, title: 'renamed', hold: 'off' }]);
  // and a session card its runs put on the card's branch is its home when no work has it
  const session = workCard('sess', { kind: 'session', branch: 'feat/old-name' } as never);
  const second = cardHomes(new Map(), [session], new Map([[item.id, session]]));
  assert.equal(homeOf(second, item.id, item, [session]), session);
});

test('markLandedWorks: a landed card whose branch was reused takes no work of the new card (its story slot names no story)', () => {
  const backlog = store();
  const old = backlog.add({ title: 'old', repo: REPO, branch: 'feat/x' });
  backlog.start(old.id, { branch: 'feat/x', repo: REPO });
  backlog.done(old.id, { mergedAt: new Date(NOW - 3600_000).toISOString() });
  const fresh = backlog.add({ title: 'fresh', repo: REPO, branch: 'feat/x' });
  backlog.start(fresh.id, { branch: 'feat/x', repo: REPO });
  const story = {
    id: 'local-x',
    kind: 'local',
    approved_at: null,
  } as unknown as BoardCard['story'];
  const onFresh = workCard('branch:x', { branch: 'feat/x', story });
  const placed = work({ key: 'branch:x', card: fresh.id });
  const homes = cardHomes(new Map([[placed.key, placed]]), [onFresh], new Map());
  markLandedWorks({
    items: backlog.items(),
    cards: [onFresh],
    nowMs: NOW,
    agents: [],
    homes,
  });
  assert.equal(onFresh.landed, undefined);
  assert.deepEqual(onFresh.story, story);
  keepWorkWorking(backlog.items(), [onFresh]);
});

test('startedLinks: the worktree a card stored is its own, whatever branch it is on now', () => {
  const backlog = store();
  const item = backlog.add({ title: 'moved', repo: REPO, branch: 'feat/old-name' });
  backlog.start(item.id, { branch: 'feat/old-name', repo: REPO });
  backlog.link(item.id, { worktree: '/dev/widgets-worktrees/moved' });
  const facts = {
    worktrees: new Map([
      [
        REPO,
        [
          { path: '/dev/widgets-worktrees/moved', branch: 'feat/new-name' },
          { path: '/dev/widgets-worktrees/else', branch: 'feat/else' },
        ],
      ],
    ]),
    sessions: [],
    agents: [],
    merged: () => null,
  };
  const found = startedLinks(backlog.items()[0], facts as never);
  assert.deepEqual(found?.worktrees, [{ path: '/dev/widgets-worktrees/moved', name: 'moved' }]);
});

const treeAt = (dir: string, branch: string): WorktreeFacts =>
  ({
    path: dir,
    main: `${dir}-main`,
    mainBranch: 'main',
    repo: REPO,
    branch,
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
  }) as WorktreeFacts;

test('worktreeSection: a worktree on a stored card’s path goes on that card by its id, not by its branch name', () => {
  const dir = tmp('key-worktree');
  const tree = treeAt(dir, 'feat/renamed-again');
  const scanner = {
    kick: () => {},
    read: () => ({ items: [tree], scanning: false, finished: NOW, prunable: [] }),
  } as unknown as WorktreeScanner;
  const watcher = { kickBranch: () => {}, branchPr: () => undefined } as unknown as PrWatcher;
  const backlog = store();
  const item = backlog.add({ title: 'wt', repo: REPO, branch: 'feat/old-name' });
  backlog.link(item.id, { worktree: dir });
  const mine = workCard('pr:12', { branch: 'feat/new-name' });
  const bystander = workCard('branch:renamed', { branch: 'feat/renamed-again' });
  const placed = work({ key: 'pr:12', card: item.id });
  const homes = cardHomes(new Map([[placed.key, placed]]), [mine, bystander], new Map());
  const section = worktreeSection({
    scanner,
    seenCheckouts: [],
    review: watcher,
    cards: [mine, bystander],
    live: [],
    sessionViews: new Map(),
    agents: [],
    keepBranches: [],
    nowMs: NOW,
    stored: backlog.items(),
    homes,
  });
  assert.equal(mine.worktrees?.length, 1);
  assert.equal(bystander.worktrees, undefined);
  assert.equal(section.items.length, 0);
});

test('worktreeSection: a folder two stored cards hold is the open card’s, not a landed older one’s', () => {
  const dir = tmp('key-worktree-reused');
  const scanner = {
    kick: () => {},
    read: () => ({
      items: [treeAt(dir, 'feat/second')],
      scanning: false,
      finished: NOW,
      prunable: [],
    }),
  } as unknown as WorktreeScanner;
  const watcher = { kickBranch: () => {}, branchPr: () => undefined } as unknown as PrWatcher;
  const backlog = store();
  const old = backlog.add({ title: 'old', repo: REPO, branch: 'feat/first', worktree: dir });
  backlog.done(old.id, { mergedAt: new Date(NOW - 3600_000).toISOString() });
  const fresh = backlog.add({ title: 'fresh', repo: REPO, branch: 'feat/second', worktree: dir });
  const onOld = workCard('pr:5', { branch: 'feat/first' });
  const onFresh = workCard('branch:second', { branch: 'feat/second' });
  const homes = cardHomes(
    new Map([
      ['pr:5', work({ key: 'pr:5', card: old.id })],
      ['branch:second', work({ key: 'branch:second', card: fresh.id })],
    ]),
    [onOld, onFresh],
    new Map(),
  );
  worktreeSection({
    scanner,
    seenCheckouts: [],
    review: watcher,
    cards: [onOld, onFresh],
    live: [],
    sessionViews: new Map(),
    agents: [],
    keepBranches: [],
    nowMs: NOW,
    stored: backlog.items(),
    homes,
  });
  assert.equal(onOld.worktrees, undefined);
  assert.equal(onFresh.worktrees?.length, 1);
});

test('a reopened card holds no story, so no earlier story is its work; a story named after the reopen is', () => {
  const backlog = store();
  const item = backlog.add({ title: 'reopened', repo: REPO });
  backlog.start(item.id, { branch: 'feat/x', repo: REPO });
  backlog.link(item.id, { story: 'local-old' });
  backlog.drop(item.id);
  backlog.reopen(item.id);
  const reopened = () => backlog.items().find((one) => one.id === item.id)!;
  assert.equal(reopened().story, null);
  backlog.link(item.id, { story: 'local-new' });
  assert.equal(reopened().story, 'local-new');
});

test('markLandedWorks: a landed card takes the work of the story its slot names, whatever the story’s times', () => {
  const backlog = store();
  const item = backlog.add({ title: 'landed', repo: REPO, branch: 'feat/x' });
  backlog.start(item.id, { branch: 'feat/x', repo: REPO });
  backlog.link(item.id, { story: 'local-x' });
  backlog.done(item.id, { mergedAt: new Date(NOW - 3600_000).toISOString() });
  const story = {
    id: 'local-x',
    kind: 'local',
    approved_at: null,
  } as unknown as BoardCard['story'];
  const onCard = workCard('branch:x', { branch: 'feat/x', story });
  const placed = work({ key: 'branch:x', card: item.id });
  const homes = cardHomes(new Map([[placed.key, placed]]), [onCard], new Map());
  markLandedWorks({ items: backlog.items(), cards: [onCard], nowMs: NOW, agents: [], homes });
  assert.equal(onCard.landed?.card, item.id);
});

test('ridingHomeOf reads the owners built with the homes: no scan of the homes per card, and a closed card is kept off another card’s work', () => {
  const backlog = store();
  const open = backlog.add({ title: 'open', repo: REPO, branch: 'feat/x' });
  const other = backlog.add({ title: 'other', repo: REPO, branch: 'feat/x' });
  const landed = backlog.add({ title: 'landed', repo: REPO, branch: 'feat/x' });
  for (const one of [open, other, landed]) {
    backlog.start(one.id, { branch: 'feat/x', repo: REPO });
  }
  backlog.done(landed.id, { sha: 'abc1234', by: 'test' });
  const onX = workCard('branch:x', { branch: 'feat/x' });
  const placed = work({ key: onX.id, card: open.id });
  const items = backlog.items();
  const byId = (id: string) => items.find((one) => one.id === id)!;
  const homes = cardHomes(new Map([[placed.key, placed]]), [onX], new Map(), items);
  assert.equal(ridingHomeOf(byId(open.id), [onX], homes), onX, 'its own work');
  assert.equal(ridingHomeOf(byId(other.id), [onX], homes), onX, 'two open cards share the work');
  assert.equal(
    ridingHomeOf(byId(landed.id), [onX], homes),
    undefined,
    'a landed card is not on an open card’s work',
  );
  const closedOwner = cardHomes(
    new Map([[placed.key, { ...placed, card: landed.id }]]),
    [onX],
    new Map(),
    items,
  );
  assert.equal(
    ridingHomeOf(byId(open.id), [onX], closedOwner),
    undefined,
    'an open card is not on a landed card’s work',
  );
  assert.equal(storedCardOf(homes, onX), open.id);

  let scans = 0;
  const counted = new Map([[open.id, onX]]);
  const iterate = counted[Symbol.iterator].bind(counted);
  counted[Symbol.iterator] = () => {
    scans += 1;
    return iterate();
  };
  const counting = homesOf(counted);
  const before = scans;
  for (let index = 0; index < 50; index += 1) {
    ridingHomeOf(byId(other.id), [onX], counting);
    storedCardOf(counting, onX);
  }
  assert.equal(scans, before);
});
