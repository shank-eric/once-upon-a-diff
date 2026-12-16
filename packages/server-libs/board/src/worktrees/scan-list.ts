import { existsSync } from 'node:fs';
import { parseWorktreeEntries, type WorktreeEntry } from '@once-upon-a-diff/adapters/git';
import { hiddenWorktree } from './worktree-parse.ts';
import type { WorktreeFacts } from './worktree-facts.ts';
import { pool } from './scan-util.ts';
import type { RepoTargets } from './scan-targets.ts';
import type { GitCall, MainInfo, Scan, Targets } from './scan-types.ts';

export async function listRepos(
  mains: MainInfo[],
  items: Map<string, WorktreeFacts>,
  git: GitCall,
  repoTargets: RepoTargets,
) {
  const next = new Map<string, WorktreeFacts>();
  const prunable: Scan['prunable'] = [];
  const queue: { entry: WorktreeEntry; main: MainInfo; targets: Targets }[] = [];
  await pool(mains, 4, async (main) => {
    const listed = await git(main.path, ['worktree', 'list', '--porcelain']);
    if (listed.code !== 0) {
      // keep what was known of this repo, except the worktrees whose folder is gone
      for (const [key, item] of items) {
        if (item.main === main.path && existsSync(item.path)) {
          next.set(key, item);
        }
      }
      return;
    }
    const entries = parseWorktreeEntries(listed.stdout);
    const targets = await repoTargets.targetsOf(main);
    for (const entry of entries.slice(1)) {
      if (entry.prunable) {
        prunable.push({
          path: entry.path,
          repo: main.repo,
          line: `git -C ${main.path} worktree prune`,
        });
      } else if (!hiddenWorktree(entry.path)) {
        queue.push({ entry, main, targets });
      }
    }
  });
  return { next, prunable, queue };
}
