import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { landingKey } from './looks-rules.ts';
import type { GitMiss } from './looks-types.ts';
import type { KeptGit } from './kept-git.ts';

/**
 * Answers the git questions a build found no kept answer for (waiting for git, as the build once did), so the next build has
 * them. The questions those answers lead to are answered in the same fill: a folder's repo also fills its worktrees, and a
 * worktree list also fills the landing of each branch the build `wanted` a landing for, so a cold build needs one fill.
 */
export async function fillMisses(
  looks: Pick<KeptGit, 'branchOf' | 'worktreesOf' | 'mergedLocally'> & {
    repoOf(cwd: string): Promise<string | null>;
  },
  misses: GitMiss[],
  wanted: Iterable<string>,
  now: number,
): Promise<void> {
  const asked = new Map<string, Promise<unknown>>();
  const lists: Worktree[][] = [];
  const ask = (key: string, look: () => Promise<unknown>): Promise<unknown> => {
    let one = asked.get(key);
    if (!one) {
      one = look();
      asked.set(key, one);
    }
    return one;
  };
  const askTrees = (cwd: string, atMs: number) =>
    ask(`trees\0${cwd}`, async () => lists.push(await looks.worktreesOf(cwd, atMs)));
  await Promise.all(
    misses.map((miss) => {
      if (miss.call === 'repoOf') {
        return Promise.all([
          looks.repoOf(miss.args[0]),
          // the folder's worktrees are asked next whatever its repo is: the build asks them once it knows the folder
          askTrees(miss.args[0], now),
        ]);
      }
      if (miss.call === 'worktreesOf') {
        return askTrees(miss.args[0], miss.args[1]);
      }
      if (miss.call === 'branchOf') {
        return looks.branchOf(...miss.args);
      }
      return ask(`landed\0${landingKey(miss.args[0], miss.args[1])}`, () =>
        looks.mergedLocally(...miss.args),
      );
    }),
  );
  const branches = [...wanted];
  await Promise.all(
    lists.flatMap((list) =>
      branches.map((branch) => {
        const key = landingKey(list, branch);
        return key ? ask(`landed\0${key}`, () => looks.mergedLocally(list, branch, now)) : null;
      }),
    ),
  );
}
