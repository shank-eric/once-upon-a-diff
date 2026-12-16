// The board's Review route records the card on the story it makes: a work or session card gets the one open card on its repo and
// branch (meta.card and the slot, even when the slot names a story the board does not show), or a new card; a card with no repo gets none. The handler is called with a stub app.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { boardRoutes } from '../src/routes/board.ts';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import type { Call } from '../src/types.ts';

function world() {
  const home = tmp('review-home');
  const repo = tmp('review-repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'switch', '-q', '-c', 'feat/x');
  writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'work');
  const review = boardRoutes.find((one) => one.route === ROUTES.boardReview)!;
  const click = async (id: string, repoName: string | null = null) => {
    const card = {
      id,
      title: 'T',
      ...(repoName ? { repo: repoName } : {}),
      review: { path: repo, branch: 'feat/x' },
    };
    const app = {
      home,
      board: { snapshot: async () => ({ lanes: [{ cards: [card] }] }), refresh: () => {} },
      links: { story: (story: string) => `http://x/${story}` },
    };
    let sent: { story: string } | null = null;
    await review.handle({
      app,
      body: { card: id },
      send: (_code: number, body: { story: string }) => (sent = body),
    } as unknown as Call);
    return sent! as { story: string };
  };
  const metaOf = (story: string) =>
    JSON.parse(readFileSync(path.join(home, story, 'meta.json'), 'utf8'));
  return { home, store: new BacklogStore(home), click, metaOf };
}

test('Review on a branch card records the open card on its branch and takes its slot, even when the slot names a story the board does not show', async () => {
  const { store, click, metaOf } = world();
  const empty = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  store.attach(empty.id, { repo: 'acme/widgets', branch: 'feat/x' });
  const made = await click('branch:acme/widgets@feat/x', 'acme/widgets');
  assert.equal(metaOf(made.story).card, empty.id);
  assert.equal(store.items().find((one) => one.id === empty.id)?.story, made.story);

  const other = world();
  const taken = other.store.add({
    title: 'B',
    repo: 'acme/widgets',
    branch: 'feat/x',
    story: 'local-gone',
  });
  other.store.attach(taken.id, { repo: 'acme/widgets', branch: 'feat/x' });
  const second = await other.click('branch:acme/widgets@feat/x', 'acme/widgets');
  assert.equal(other.metaOf(second.story).card, taken.id);
  assert.equal(other.store.items().find((one) => one.id === taken.id)?.story, second.story);
});

test('Review on a card the store does not have, with a repo, joins the one open card on its branch or makes one; with no repo it writes no card', async () => {
  const { store, click, metaOf } = world();
  const open = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  store.attach(open.id, { repo: 'acme/widgets', branch: 'feat/x' });
  const joined = await click('branch:acme/widgets@feat/x', 'acme/widgets');
  assert.equal(metaOf(joined.story).card, open.id);
  assert.equal(store.items().length, 1);
  assert.equal(store.items()[0].story, joined.story);

  const alone = world();
  const made = await alone.click('branch:acme/widgets@feat/x', 'acme/widgets');
  const [card] = alone.store.items();
  assert.equal(alone.metaOf(made.story).card, card.id);
  assert.equal(card.story, made.story);

  const bare = world();
  const none = await bare.click('ic_notstored01');
  assert.equal(bare.metaOf(none.story).card, undefined);
  assert.equal(bare.store.items().length, 0);
});
