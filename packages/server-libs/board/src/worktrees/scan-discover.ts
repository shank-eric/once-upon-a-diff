import { repoOfRemote } from '@once-upon-a-diff/foundation/repos';
import { parseWorktreeEntries } from '@once-upon-a-diff/adapters/git';
import { foldersWithGit, real } from './worktree-parse.ts';
import { pool } from './scan-util.ts';
import type { GitCall, MainInfo } from './scan-types.ts';

export async function discoverMains(
  seeds: string[],
  dirs: string[],
  git: GitCall,
): Promise<Map<string, MainInfo>> {
  const candidates = new Set<string>(seeds);
  for (const dir of dirs) {
    for (const found of await foldersWithGit(dir, 2)) {
      candidates.add(found);
    }
  }
  const mains = new Map<string, MainInfo>();
  await pool([...candidates], 4, async (dir) => {
    const listed = await git(dir, ['worktree', 'list', '--porcelain']);
    if (listed.code !== 0) {
      return;
    }
    const entries = parseWorktreeEntries(listed.stdout);
    if (entries.length < 2) {
      return;
    }
    const key = real(entries[0].path);
    if (mains.has(key)) {
      return;
    }
    const remote = await git(entries[0].path, ['remote', 'get-url', 'origin']);
    mains.set(key, {
      path: entries[0].path,
      repo: remote.code === 0 ? repoOfRemote(remote.stdout) : null,
      branch: entries[0].branch,
    });
  });
  return mains;
}
