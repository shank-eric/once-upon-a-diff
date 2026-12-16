import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, statSync, utimesSync } from 'node:fs';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { moveBranch } from '@once-upon-a-diff/core/features/runs/move-branch';
import { readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { Board } from '../src/index.ts';
import { registrySource } from '../src/sessions/sources.ts';
import { fakeWatcher, prInfo } from './board-fixtures.ts';

/*
 * `backlog branch` after a rename: the card's story follows the card, so the board shows the one piece of work once, in PR open.
 */

const NOW = new Date('2026-10-26T19:00:00Z');
const OLD = 'chore/deps-rollup';
const NEW = 'chore/bump-yarn-lock';

async function renamed(label: string, typedPr: number | null) {
  const home = tmp(`branch-move-${label}`);
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp(`branch-move-${label}-s`) });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Bump the lock', repo: 'acme/widgets' });
  store.start(item.id, { branch: OLD, repo: 'acme/widgets', by: 'build-lock' });
  store.skipCritic(item.id, true);
  const built = '2026-10-26T18:20:00Z';
  localStory(home, 'local-lock', checkoutOf('widgets', NEW), OLD, {
    built_at: built,
    head: OLD,
    head_oid: 'a'.repeat(40),
    card: item.id,
  });
  store.link(item.id, { story: 'local-lock', ...(typedPr ? { pr: typedPr } : {}) });
  moveBranch(home, item.id, NEW);
  const info = prInfo(7236, { branch: NEW });
  const { watcher } = fakeWatcher([info], {
    [`acme/widgets@${NEW}`]: { number: 7236, state: 'open', merged_at: null },
  });
  const board = new Board(home, new StoryStore({ home }), watcher, new Builds(home), {
    source: registrySource,
    now: () => NOW,
  });
  await board.snapshot();
  await board.idle();
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  return {
    meta: readJson<{ branch: string; head: string }>(
      path.join(home, 'local-lock', 'meta.json'),
      null,
    ),
    mine: cards.filter((card) => card.story?.id === 'local-lock' || card.backlog?.id === item.id),
  };
}

for (const [label, typedPr] of [
  ['no-pr', null],
  ['pr', 7236],
] as const) {
  test(`backlog branch moves the story too: one PR open card (${label} number on the card)`, async () => {
    const { meta, mine } = await renamed(label, typedPr);
    assert.equal(meta?.branch, NEW);
    assert.equal(meta?.head, NEW);
    assert.equal(mine.length, 1, JSON.stringify(mine.map((card) => [card.id, card.column])));
    assert.equal(mine[0].column, 'pr_open');
  });
}

/*
 * A story the move must not touch, or must touch carefully: each case fails without its rule in move-branch.ts.
 */

const metaOf = (home: string) =>
  readJson<Record<string, string>>(path.join(home, 'l1', 'meta.json'), null) ?? {};

function cardWithStory(
  label: string,
  extra: Record<string, unknown>,
  state: Record<string, unknown> = {},
) {
  const home = tmp(`branch-move-${label}`);
  const store = new BacklogStore(home);
  const item = store.add({ title: 'x', repo: 'acme/widgets' });
  store.start(item.id, { branch: OLD, repo: 'acme/widgets', by: 'b' });
  localStory(
    home,
    'l1',
    checkoutOf('widgets', NEW),
    OLD,
    { head: OLD, card: item.id, ...extra },
    state,
  );
  store.link(item.id, { story: 'l1' });
  return { home, id: item.id };
}

test('a story that is not local is left alone', () => {
  const { home, id } = cardWithStory('kind', { kind: 'pr' });
  moveBranch(home, id, NEW);
  assert.equal(metaOf(home).branch, OLD);
});

test('a story marked pr or delivered is left alone', () => {
  for (const mark of ['pr', 'delivered']) {
    const record = { at: '2026-10-26T18:00:00Z', by: mark, head_oid: 'a'.repeat(40) };
    const { home, id } = cardWithStory(`mark-${mark}`, {}, { 'review.json': { mark: record } });
    moveBranch(home, id, NEW);
    assert.equal(metaOf(home).branch, OLD, mark);
  }
});

test('a second run finishes a move that stopped after the card, with or without refs/heads/', () => {
  for (const head of [OLD, `refs/heads/${OLD}`]) {
    const { home, id } = cardWithStory('rerun', { head });
    new BacklogStore(home).start(id, { branch: NEW, repo: 'acme/widgets' });
    moveBranch(home, id, NEW);
    assert.equal(metaOf(home).branch, NEW);
    assert.equal(metaOf(home).head, head.replace(OLD, NEW));
  }
});

test('a story that already names the new branch and head is not written', () => {
  const { home, id } = cardWithStory('same', { branch: NEW, head: NEW });
  const file = path.join(home, 'l1', 'meta.json');
  const before = readFileSync(file, 'utf8');
  const when = new Date('2020-01-01T00:00:00Z');
  utimesSync(file, when, when);
  moveBranch(home, id, NEW);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(statSync(file).mtimeMs, when.getTime());
});

test('the meta file keeps its time', () => {
  const { home, id } = cardWithStory('time', {});
  const file = path.join(home, 'l1', 'meta.json');
  const when = new Date('2020-01-01T00:00:00Z');
  utimesSync(file, when, when);
  moveBranch(home, id, NEW);
  assert.equal(metaOf(home).branch, NEW);
  assert.equal(statSync(file).mtimeMs, when.getTime());
});
