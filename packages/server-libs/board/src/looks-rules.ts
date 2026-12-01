/** The rules the kept git answers share between `KeptLooks` (the live ones) and `facts.ts` (the copy a build reads). */
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';

/** The key of a branch's landing answer (the repo's main checkout and the branch), or null when the worktrees hold no such branch: nothing to look at. */
export function landingKey(trees: Worktree[], branch: string): string | null {
  const main = trees[0];
  return main && trees.some((tree) => tree.branch === branch) ? `${main.path}@${branch}` : null;
}

/** What a moved-past pair answers: its own answer, else what the branch's last tip answered (so the card keeps its column), else none. */
export function movedAnswer(
  own: boolean | null | undefined,
  last: boolean | undefined,
): boolean | null {
  return own ?? last ?? null;
}
