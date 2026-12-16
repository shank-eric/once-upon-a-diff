import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { finishRun, startRun } from '@once-upon-a-diff/core/features/runs/service';
import { recordFix } from '@once-upon-a-diff/core/features/runs/record-fix';
import { runRegistry } from '@once-upon-a-diff/core/features/runs/registry';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { noPrWatcher } from '../src/index.ts';
import { movedCards } from '../src/stages/moved.ts';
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

interface CardSpec {
  key: string;
  branch: string;
  end: 'landed' | 'dropped';
  /** the run it finished at TIP, under this branch name */
  ranOn?: string;
}

// each row: the tip is the commit a finished run made; does a run of the card the board judges account for it?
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
    name: 'landed card, its own run finished under another branch name',
    cards: [{ key: 'a', branch: BRANCH, end: 'landed', ranOn: 'feat/renamed' }],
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
      } else {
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
      assignCards(works, new BacklogStore(home).items(), noPrWatcher);
      return movedCards({
        cards: [card],
        toldHeads: new Map([['s1', TOLD]]),
        trees: [tree],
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
    assert.ok(boardCovering());
  });
}
