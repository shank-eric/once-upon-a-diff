/** `backlog done` records the attach (the named writer) for a card with a repo and a branch and none recorded, so its landing finds its work card. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { markLandedWorks } from '@once-upon-a-diff/board/stages/backlog';
import { cardHomes } from '@once-upon-a-diff/board/stages/homes';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { runVerb, tmp } from './helpers.ts';

const REPO = 'acme/widgets';

test('done attaches a card with a repo and a branch before it lands; one with no branch, or already attached, gets none', async () => {
  const home = tmp('done-attach-home');
  const store = new BacklogStore(home);
  const branched = store.add({ title: 'branched', repo: REPO, branch: 'feat/x' });
  const bare = store.add({ title: 'bare', repo: REPO });
  const placed = store.add({ title: 'placed', repo: REPO, branch: 'feat/y' });
  store.attach(placed.id, { repo: REPO, branch: 'feat/z' });
  for (const id of [branched.id, bare.id, placed.id]) {
    const done = await runVerb(home, ['backlog', 'done', id, '--by', 'tester']);
    assert.equal(done.code, 0, done.stderr);
  }
  const items = store.items();
  const byId = (id: string) => items.find((one) => one.id === id)!;
  assert.equal(byId(branched.id).attached?.branch, 'feat/x');
  assert.equal(byId(branched.id).attached?.repo, REPO);
  assert.equal(byId(bare.id).attached, null);
  assert.equal(byId(placed.id).attached?.branch, 'feat/z', 'a recorded attach is kept');
  assert.ok(byId(branched.id).landed_at, 'and it landed');
});

const HOUR = 3600_000;
const LANDED = Date.parse('2026-12-15T12:00:00Z');
const workCard = (id: string): BoardCard =>
  ({
    id,
    kind: 'work',
    repo: REPO,
    branch: 'feat/x',
    pr: null,
    sessions: [],
    agents: [],
    story: { id: 's1', kind: 'local', approved_at: null },
  }) as unknown as BoardCard;

async function landedBranchCard(home: string) {
  const store = new BacklogStore(home);
  const item = store.add({ title: 'on a branch', repo: REPO, branch: 'feat/x' });
  const done = await runVerb(home, ['backlog', 'done', item.id]);
  assert.equal(done.code, 0, done.stderr);
  const landed = store.items().find((one) => one.id === item.id)!;
  return { store, landed: { ...landed, landed_at: new Date(LANDED).toISOString() } };
}

const stories = () =>
  new Map([['s1', { built_at: new Date(LANDED - 2 * HOUR).toISOString() }]]) as never;

test('a card added on a branch and landed by done marks its branch’s story Done, the keeper’s card for the story beside it', async () => {
  const { store, landed } = await landedBranchCard(tmp('done-attach-keeper'));
  const keeper = store.add({ title: 'keeper’s card for the story', repo: REPO });
  const card = workCard('story:s1');
  const homes = cardHomes(
    new Map([['story:s1', { key: 'story:s1', card: keeper.id } as never]]),
    [card],
    new Map(),
  );
  markLandedWorks({
    items: [landed, store.items().find((one) => one.id === keeper.id)!] as never,
    cards: [card],
    nowMs: LANDED + HOUR / 2,
    stories: stories(),
    homes,
  });
  assert.equal((card as { landed?: { card: string } }).landed?.card, landed.id);
});

test('a card landed by done before the keeper linked its story marks the story Done', async () => {
  const { landed } = await landedBranchCard(tmp('done-attach-unlinked'));
  const card = workCard('story:s1');
  markLandedWorks({
    items: [landed] as never,
    cards: [card],
    nowMs: LANDED + HOUR / 2,
    stories: stories(),
  });
  assert.equal((card as { landed?: { card: string } }).landed?.card, landed.id);
});
