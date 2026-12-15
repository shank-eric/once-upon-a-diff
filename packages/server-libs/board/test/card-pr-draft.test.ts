import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Board, noPrWatcher } from '../src/index.ts';
import { registrySource } from '../src/sessions/sources.ts';
import { NOW, checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';

test('a local story card says it has PR text only when the story has a pr-draft.json', async () => {
  const home = tmp('board-pr-draft');
  const withDraft = checkoutOf('widgets', 'feat/draft');
  const plain = checkoutOf('widgets', 'feat/plain');
  const built = new Date(NOW.getTime() - 20 * 60000).toISOString();
  localStory(home, 'local-draft', withDraft, 'feat/draft', { built_at: built });
  localStory(home, 'local-plain', plain, 'feat/plain', { built_at: built });
  writeJson(path.join(home, 'state', 'local-draft', 'pr-draft.json'), {
    title: 'T',
    body: 'B',
    base: null,
    at: built,
  });
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => NOW,
  });
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  assert.equal(cards.find((card) => card.story?.id === 'local-draft')?.story?.pr_draft, true);
  assert.equal(cards.find((card) => card.story?.id === 'local-plain')?.story?.pr_draft, undefined);
});
