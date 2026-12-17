import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { KeptLooks, type LooksHost } from '../src/kept-looks.ts';
import { TIP_MS } from '../src/constants.ts';
import type { WorktreeFacts } from '../src/worktrees/worktrees.ts';
import { movedCards } from '../src/stages/moved.ts';

/*
 * Thirty cards ask for their branch's tip through the real TipLooks (more than the six it runs at once), the clock stepped
 * between builds: every one gets an answer within a few builds, a retold branch stops being moved and a new commit is seen.
 */

const sha = (letter: string, index: number) => letter.repeat(39) + String.fromCharCode(97 + index);
const COUNT = 30;
const RETOLD = COUNT - 1;
const NEW_COMMIT = COUNT - 2;

const trees = Array.from({ length: COUNT }, (_, index) => ({
  repo: 'acme/widgets',
  branch: `feat/${index}`,
  head: sha('a', index % 26),
  path: `/wt/${index}`,
  defaultBranch: 'main',
})) as WorktreeFacts[];
const told = new Map(trees.map((_, index) => [`s${index}`, sha('b', index % 26)]));
const cards = trees.map((tree, index) => ({
  kind: 'work',
  repo: tree.repo,
  branch: tree.branch,
  pr: null,
  story: { id: `s${index}`, kind: 'local', reviewed: false, approved_at: null, unread_answers: 0 },
})) as unknown as BoardCard[];

test('thirty cards all get a tip within a few builds: the retold one is not moved, the new commit is', async (testContext) => {
  let now = 1_000_000;
  testContext.mock.method(Date, 'now', () => now);
  const tips = new Map(
    trees.map((tree, index) => [`refs/heads/${tree.branch}`, sha('b', index % 26)]),
  );
  tips.set(`refs/heads/feat/${NEW_COMMIT}`, sha('c', NEW_COMMIT % 26));
  const host = {
    home: tmp('tip-looks-fair'),
    options: {
      tipOf: async (_repo: string, ref: string) => ({ tip: tips.get(ref) ?? null, killed: false }),
    },
    invalidate: () => undefined,
    invalidateSoft: () => undefined,
  } as unknown as LooksHost;
  const looks = new KeptLooks(host);
  const build = async () => {
    const moved = movedCards({
      cards,
      toldHeads: told,
      trees,
      tipOf: looks.lookups.tipOf,
      movedPast: () => true,
    });
    await looks.idle();
    now += TIP_MS + 1;
    return [...moved.keys()];
  };

  await build();
  await build();
  const third = await build();
  assert.deepEqual(
    third.map((card) => card.branch),
    [`feat/${NEW_COMMIT}`],
    'the new commit is seen and the retold branch is not moved',
  );
  assert.ok(!third.some((card) => card.branch === `feat/${RETOLD}`));
});
