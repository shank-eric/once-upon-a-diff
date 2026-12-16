// A local story lives in the once-upon home and records its repo, branch and main checkout, so it outlives its worktree.
// It takes the board (a Board over a real home), the story store and a real git repo with a worktree: one test through all three.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { sinceReport } from '@once-upon-a-diff/core/features/review/since';
import { Board, noPrWatcher } from '../src/index.ts';
import { registrySource } from '../src/sessions/sources.ts';

const metaOf = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));

test('a local story told in a worktree renders, updates and joins its card after the worktree is removed', async () => {
  const fixture = worktreeFixture();
  const home = tmp('story-home');
  const worktree = fixture.add('feat/told');
  fixture.commit(worktree, 'first');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'Told', repo: 'acme/widgets', story: 'local-told' });
  store.start(card.id, { branch: 'feat/told' });

  const chapters = path.join(tmp('chapters'), 'chapters.json');
  writeFileSync(
    chapters,
    JSON.stringify({
      title: 'Told',
      overview: 'one change',
      refs: [],
      chapters: [
        {
          title: 'The change',
          summary: 'a.txt',
          narrative: 'It changes a.txt.',
          refs: [],
          files: ['a.txt'],
        },
      ],
    }),
  );
  const made = createLocalStory({ home, repo: worktree, base: 'main', id: 'local-told', chapters });
  assert.equal(
    path.dirname(made.dir),
    home,
    'the story folder is in the home, not in the worktree',
  );
  writeFileSync(
    path.join(made.dir, 'meta.json'),
    JSON.stringify({ ...metaOf(made.dir), card: card.id }),
  );
  const told = metaOf(made.dir);
  assert.equal(told.repo, 'acme/widgets');
  assert.equal(told.branch, 'feat/told');
  assert.equal(told.checkout, fixture.main);

  git(fixture.main, 'worktree', 'remove', '--force', worktree);
  assert.ok(!existsSync(worktree));

  // the page still renders
  const stories = new StoryStore({ home });
  const page = stories.load('local-told');
  assert.ok(page?.local, 'the local page data is there');
  assert.equal(page.local.commits.length, 1);

  // `update` works after a new commit on the branch, read through the recorded main checkout
  git(fixture.main, 'checkout', '-q', 'feat/told');
  fixture.commit(fixture.main, 'second', 3);
  git(fixture.main, 'checkout', '-q', 'main');
  const tip = git(fixture.main, 'rev-parse', 'feat/told').trim();
  const report = sinceReport(home, made.dir, 'local-told', []);
  assert.equal(report.head, tip, 'a HEAD story follows refs/heads/<recorded branch>');
  assert.equal(metaOf(made.dir).head_oid, tip);

  // the board links the story to its card through the card's recorded story and attach, never the worktree path
  const board = new Board(home, stories, noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
  });
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  const mine = cards.filter((one) => one.story?.id === 'local-told');
  assert.equal(mine.length, 1);
  assert.deepEqual(
    mine[0].from_backlog?.map((one) => one.id),
    [card.id],
  );
});
