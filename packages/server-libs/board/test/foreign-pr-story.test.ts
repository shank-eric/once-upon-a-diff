import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { registerRuns } from '@once-upon-a-diff/state/test/helpers';
import { checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { Board } from '../src/index.ts';
import { registrySource } from '../src/sessions/sources.ts';
import { fakeWatcher, prInfo } from './board-fixtures.ts';
import { storyIdForPr } from '@once-upon-a-diff/terms/ids';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { indexStory } from '@once-upon-a-diff/stories/placement';

/*
 * A started card whose branch has an open PR by someone else (Dependabot #7170's shape) and a local story that waits for your
 * review: the watcher's `pr` mark (a PR exists) does not retire it, and the card is in Ready for your review with its story,
 * not on the GitHub side. Whole board builds, because the rule spans stages/cards.ts (reviewed) and columns/index.ts (column).
 */

const NOW = new Date('2026-10-26T19:00:00Z');
const BRANCH = 'rollup-removal';
const PR_STORY = storyIdForPr('acme/widgets', 7170);

async function cardWith(
  label: string,
  pr: Partial<PrInfo>,
  story: { approved?: boolean; followed?: boolean } = {},
  branchPrKnown = true,
  aheadOf?: (checkout: string, branch: string) => Promise<number | 'diverged' | null>,
) {
  const home = tmp(`foreign-pr-${label}`);
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp(`foreign-pr-${label}-s`) });
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Remove rollup', repo: 'acme/widgets' });
  store.start(item.id, { branch: BRANCH, repo: 'acme/widgets', by: 'build-rollup' });
  // the real cards: the card links its PR and its local story (`card status`), whatever opened the PR
  store.link(item.id, { pr: 7170, story: 'local-rollup' });
  store.skipCritic(item.id, true);
  registerRuns(home, {
    sid: '54736864',
    kind: 'author',
    card: item.id,
    branch: BRANCH,
    repo: 'acme/widgets',
    name: 'build-rollup',
    task: 'remove',
    started: '2026-10-26T18:00:00Z',
    now: { state: 'done', at: '2026-10-26T18:10:00Z', outcome: 'built' },
  });
  const head = 'a'.repeat(40);
  localStory(
    home,
    'local-rollup',
    checkoutOf('widgets', BRANCH),
    BRANCH,
    { built_at: '2026-10-26T18:20:00Z', head_oid: head, card: item.id },
    {
      // what the watcher wrote for a story whose branch has a PR (the real record of #7170), and the approval if there is one
      'review.json': {
        mark: { at: '2026-10-26T18:25:00Z', by: 'pr', head_oid: head },
        ...(story.approved
          ? { approval: { at: '2026-10-26T18:30:00Z', head_oid: head, base_oid: null } }
          : {}),
      },
    },
  );
  if (story.followed) {
    // what a follow leaves (core's orchestration followPr): the PR's own story, reviewed by the carried manual mark
    writeJson(path.join(home, PR_STORY, 'meta.json'), {
      kind: 'github',
      repo: 'acme/widgets',
      number: 7170,
      url: 'https://github.com/acme/widgets/pull/7170',
      pr_title: 'Remove rollup',
      head_oid: 'b'.repeat(40),
    });
    writeJson(path.join(home, PR_STORY, 'chapters.json'), {
      title: 'Rollup removal',
      chapters: [],
    });
    indexStory(home, PR_STORY, path.join(home, PR_STORY));
    // the follow stamps the carried position now, so the story it publishes is not "built after you looked"
    writeJson(path.join(home, 'state', PR_STORY, 'position.json'), {
      step: 0,
      at: new Date().toISOString(),
    });
    writeJson(path.join(home, 'state', PR_STORY, 'review.json'), {
      mark: { at: '2026-10-26T18:30:00Z', by: 'manual' },
    });
  }
  const info = prInfo(7170, { branch: BRANCH, ...pr });
  // the PR is in no GitHub list (not requested from you, not yours): only the card's link and, when the watcher has asked, the
  // branch's PR reach it. A story the watcher marked `pr` is never asked about its branch, so `branchPrKnown` false is the live case
  const { watcher } = fakeWatcher(
    [info],
    branchPrKnown
      ? {
          'acme/widgets@rollup-removal': {
            number: 7170,
            state: info.state === 'merged' ? 'merged' : 'open',
            merged_at: info.merged_at,
          },
        }
      : {},
  );
  const board = new Board(home, new StoryStore({ home }), watcher, new Builds(home), {
    source: registrySource,
    now: () => NOW,
    ...(aheadOf && { aheadOf }),
  });
  await board.snapshot();
  await board.idle(); // the look at origin runs in the background, in kick slices
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  return cards.find(
    (card) =>
      card.story?.id === 'local-rollup' ||
      card.story?.id === PR_STORY ||
      card.backlog?.id === item.id,
  );
}

const dependabot = { author: 'dependabot', mine: false };

test("someone else's open PR the watcher has not matched to the branch: the card's link reaches it", async () => {
  const card = await cardWith('linked', dependabot, {}, false);
  assert.equal(card?.column, 'ready');
  assert.equal(card?.story?.id, 'local-rollup');
  assert.equal(card?.story?.reviewed, false);
});

test("someone else's open PR with a local story that waits: Ready for your review, with the story", async () => {
  const card = await cardWith('foreign', dependabot);
  assert.equal(card?.column, 'ready');
  assert.equal(card?.story?.id, 'local-rollup');
  assert.equal(card?.story?.kind, 'local');
  assert.equal(card?.story?.reviewed, false, 'the pr mark says a PR exists, not that you reviewed');
});

test('your own PR keeps its rule: the pr mark retires the story, so no story card is drawn (as on main)', async () => {
  for (const branchPrKnown of [true, false]) {
    const card = await cardWith('own', { author: 'octocat', mine: true }, {}, branchPrKnown);
    assert.equal(card?.story ?? null, null);
  }
});

test("someone else's merged PR is not Ready", async () => {
  const card = await cardWith('merged', {
    ...dependabot,
    state: 'merged',
    merged_at: '2026-10-26T18:50:00Z',
  });
  assert.notEqual(card?.column, 'ready');
});

test("an approved local story on someone else's PR is not Ready (approval ends the review)", async () => {
  const card = await cardWith('approved', dependabot, { approved: true });
  assert.equal(card?.column, 'pr_open');
  assert.equal(card?.story?.reviewed, true);
});

test('a stub PR (GitHub has not said who wrote it) is not foreign: it stays on the PR side', async () => {
  const card = await cardWith('stub', { author: null, mine: false });
  assert.notEqual(card?.column, 'ready');
});

test("an approved local story on someone else's PR whose checkout has commits on top is Ready to ship; once pushed it is PR open", async () => {
  const ahead = await cardWith('ahead', dependabot, { approved: true }, true, async () => 2);
  assert.equal(ahead?.column, 'ship');
  assert.equal(ahead?.ahead?.count, 2);
  const pushed = await cardWith('pushed', dependabot, { approved: true }, true, async () => 0);
  assert.equal(pushed?.column, 'pr_open');
});

test("someone else's PR whose branch was rewritten (diverged) is Ready to ship with the rewritten look", async () => {
  const card = await cardWith(
    'rewritten',
    dependabot,
    { approved: true },
    true,
    async () => 'diverged',
  );
  assert.equal(card?.column, 'ship');
  assert.equal(card?.ahead?.diverged, true);
  assert.ok((card?.ahead?.count ?? 0) >= 1);
});

test("a local story that followed its branch onto someone else's PR shows as the PR's story, reviewed, and no local story", async () => {
  const card = await cardWith('followed', dependabot, { followed: true });
  assert.equal(card?.story?.id, PR_STORY);
  assert.equal(card?.story?.kind, 'pr');
  assert.equal(
    card?.column,
    'pr_open',
    'a reviewed story on a foreign open PR waits on the PR, as an approved local one does',
  );
  assert.equal(card?.story?.reviewed, true);
  const everything = card ? [card] : [];
  assert.ok(everything.every((one) => one.story?.id !== 'local-rollup'));
});
