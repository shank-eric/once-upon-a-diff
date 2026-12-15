// The board's Review route records the card on the story it makes: a stored card gets meta.card and fills an empty slot only;
// a card the store does not have (a card of the board's own making) writes nothing. The handler is called with a stub app.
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
  const click = async (id: string) => {
    const card = { id, review: { path: repo, branch: 'feat/x' } };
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

test('Review on a stored card records meta.card and fills an empty slot, never replacing one', async () => {
  const { store, click, metaOf } = world();
  const empty = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const made = await click(empty.id);
  assert.equal(metaOf(made.story).card, empty.id);
  assert.equal(store.items().find((one) => one.id === empty.id)?.story, made.story);

  const taken = store.add({
    title: 'B',
    repo: 'acme/widgets',
    branch: 'feat/x',
    story: 'local-kept',
  });
  await click(taken.id);
  assert.equal(store.items().find((one) => one.id === taken.id)?.story, 'local-kept');
});

test('Review on a card the store does not have writes no card', async () => {
  const { store, click, metaOf } = world();
  const made = await click('ic_notstored01');
  assert.equal(metaOf(made.story).card, undefined);
  assert.equal(store.items().length, 0);
});
