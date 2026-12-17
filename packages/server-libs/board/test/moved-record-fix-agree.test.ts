import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { ensureCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { finishRun, startRun } from '@once-upon-a-diff/core/features/runs/service';
import { recordFix } from '@once-upon-a-diff/core/features/runs/record-fix';
import { runRegistry } from '@once-upon-a-diff/core/features/runs/registry';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { movedCards } from '../src/stages/moved.ts';
import { noPrWatcher } from '../src/index.ts';
import { assignCards, startWork } from '../src/stages/works.ts';
import { cardHomes } from '../src/stages/homes.ts';
import type { Work } from '../src/stages/types.ts';
import type { WorktreeFacts } from '../src/worktrees/worktrees.ts';

const SID = 'abcdef01';
const REPO = 'acme/widgets';
const BRANCH = 'feat/x';
const TOLD = 'a'.repeat(40);
const TIP = 'b'.repeat(40);
const tree = {
  repo: REPO,
  branch: BRANCH,
  head: TIP,
  path: '/wt/x',
  defaultBranch: 'main',
} as WorktreeFacts;

const headsOf = (trees: WorktreeFacts[]) => (checkout: string, ref: string) =>
  trees.find((one) => one.path === checkout && `refs/heads/${one.branch}` === ref)?.head ?? null;

interface CardSpec {
  key: string;
  branch: string;
  end: 'open' | 'landed' | 'dropped';
  /** the story the card recorded */
  story?: string;
  /** the run it finished at TIP, under this branch name */
  ranOn?: string;
}

// each row: the tip is the commit a finished run made; does a run of the card the board judges account for it? The board's work
// carries local story s1; recordFix looks the open card up by branch, else the landed one, which the board reaches only by a story
// or PR the card recorded (the keeper then links s1 onto an open card, and makes none for a story a landed card holds: the last assert)
const rows: { name: string; cards: CardSpec[]; covered: boolean }[] = [
  {
    name: 'landed card, the run is on another card',
    cards: [
      { key: 'a', branch: BRANCH, end: 'landed' },
      { key: 'b', branch: 'feat/y', end: 'landed', ranOn: BRANCH },
    ],
    covered: false,
  },
  {
    name: 'two landed cards, the run is on the second',
    cards: [
      { key: 'a', branch: BRANCH, end: 'landed' },
      { key: 'b', branch: BRANCH, end: 'landed', ranOn: BRANCH },
    ],
    covered: false,
  },
  {
    name: 'no card on the branch, the run is on another card',
    cards: [{ key: 'b', branch: 'feat/y', end: 'landed', ranOn: BRANCH }],
    covered: false,
  },
  {
    name: 'dropped card only, its own run',
    cards: [{ key: 'a', branch: BRANCH, end: 'dropped', ranOn: BRANCH }],
    covered: false,
  },
  {
    name: 'open card that recorded the story, its own run finished under another branch name',
    cards: [{ key: 'a', branch: BRANCH, end: 'open', story: 's1', ranOn: 'feat/renamed' }],
    covered: true,
  },
  {
    name: 'landed card that recorded the story, its own run finished under another branch name',
    cards: [{ key: 'a', branch: BRANCH, end: 'landed', story: 's1', ranOn: 'feat/renamed' }],
    covered: true,
  },
];

for (const row of rows) {
  test(`the board and recordFix agree: ${row.name}`, async () => {
    const home = tmp('moved-agree');
    const store = new BacklogStore(home);
    const ids = new Map<string, string>();
    for (const spec of row.cards) {
      const item = store.add({ title: spec.key, repo: REPO });
      store.start(item.id, { branch: spec.branch, repo: REPO });
      if (spec.story) {
        store.link(item.id, { story: spec.story });
      }
      ids.set(spec.key, item.id);
      if (spec.ranOn) {
        const name = `fix-${spec.key}`;
        await startRun(home, {
          name,
          sid: SID,
          task: 'fix',
          cwd: home,
          card: item.id,
          role: 'fixer',
        });
        finishRun(home, name, {
          sid: SID,
          state: 'done',
          outcome: 'fixed',
          result: { commit: TIP, branch: spec.ranOn, card: item.id },
        });
      }
    }
    for (const spec of row.cards) {
      const id = ids.get(spec.key) as string;
      if (spec.end === 'landed') {
        store.done(id);
      } else if (spec.end === 'dropped') {
        store.drop(id);
      }
    }

    const boardCovering = () => {
      const card = {
        id: 'work',
        kind: 'work',
        repo: REPO,
        branch: BRANCH,
        pr: null,
        sessions: [],
        agents: [],
        story: { id: 's1', kind: 'local', reviewed: false, approved_at: null, unread_answers: 0 },
      } as unknown as BoardCard;
      const works = new Map<string, Work>();
      startWork(works, {
        key: card.id,
        repo: REPO,
        number: null,
        branch: BRANCH,
        story: null,
        mergedAt: null,
        title: null,
        built: false,
      });
      (works.get(card.id) as Work).local = { id: 's1' } as Work['local'];
      assignCards(works, new BacklogStore(home).items(), noPrWatcher);
      return movedCards({
        cards: [card],
        toldHeads: new Map([['s1', TOLD]]),
        trees: [tree],
        tipOf: headsOf([tree]),
        movedPast: () => true,
        agents: runRegistry(home).agents(),
        homes: cardHomes(works, [card], new Map()),
      }).get(card)?.covering;
    };

    assert.equal(!!boardCovering(), row.covered);
    const recorded = await recordFix(home, {
      repo: REPO,
      branch: BRANCH,
      sha: TIP,
      checkout: null,
      task: 'fix it',
      sid: SID,
    });
    assert.equal(recorded.covered, row.covered);
    if (!row.cards.some((spec) => spec.end === 'landed' && spec.story)) {
      ensureCard(store, {
        source: 'story',
        title: 'story',
        repo: REPO,
        branch: BRANCH,
        story: 's1',
      });
    }
    assert.ok(boardCovering());
  });
}

test('a card attached to the branch is judged the same before and after the keeper links its PR', async () => {
  const home = tmp('moved-two-builds');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'attached', repo: REPO });
  store.start(item.id, { branch: BRANCH, repo: REPO });
  await startRun(home, {
    name: 'fix-a',
    sid: SID,
    task: 'fix',
    cwd: home,
    card: item.id,
    role: 'fixer',
  });
  finishRun(home, 'fix-a', {
    sid: SID,
    state: 'done',
    outcome: 'fixed',
    result: { commit: TIP, branch: BRANCH, card: item.id },
  });
  const build = () => {
    const card = {
      id: 'work',
      kind: 'work',
      repo: REPO,
      branch: BRANCH,
      pr: null,
      sessions: [],
      agents: [],
      story: { id: 's1', kind: 'local', reviewed: false, approved_at: null, unread_answers: 0 },
    } as unknown as BoardCard;
    const works = new Map<string, Work>();
    startWork(works, {
      key: card.id,
      repo: REPO,
      number: 9,
      branch: BRANCH,
      story: null,
      mergedAt: null,
      title: null,
      built: false,
    });
    assignCards(works, new BacklogStore(home).items(), noPrWatcher);
    const covering = movedCards({
      cards: [card],
      toldHeads: new Map([['s1', TOLD]]),
      trees: [tree],
      tipOf: headsOf([tree]),
      movedPast: () => true,
      agents: runRegistry(home).agents(),
      homes: cardHomes(works, [card], new Map()),
    }).get(card)?.covering;
    return { card: works.get(card.id)?.card, covered: !!covering };
  };
  const first = build();
  assert.deepEqual(first, { card: item.id, covered: true });
  store.link(item.id, { pr: 9 });
  assert.deepEqual(build(), first);
});
