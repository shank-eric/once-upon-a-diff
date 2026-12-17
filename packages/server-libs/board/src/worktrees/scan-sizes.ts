import type { Runner } from '@once-upon-a-diff/adapters/os';
import type { WorktreeFacts } from './worktree-facts.ts';
import { SIZE_MS, SIZE_TTL_MS, pool } from './scan-util.ts';

export function carrySize(from: WorktreeFacts | undefined, target: WorktreeFacts): void {
  if (from && (from.sizeAt ?? 0) > (target.sizeAt ?? 0)) {
    target.sizeKb = from.sizeKb;
    target.sizeAt = from.sizeAt;
  }
}

export async function measureSizes(
  items: () => Map<string, WorktreeFacts>,
  run: Runner,
  now: () => number,
): Promise<void> {
  const began = now();
  const due = [...items().values()]
    .filter((item) => item.sizeAt === null || began - item.sizeAt > SIZE_TTL_MS)
    .map((item) => item.path);
  await pool(due, 1, async (dir) => {
    const out = await run('du', ['-sk', dir], SIZE_MS);
    const kilobytes = out.code === 0 ? Number.parseInt(out.stdout) : NaN;
    // the item a later scan may have replaced, not the one measured
    const current = items().get(dir);
    if (current && Number.isFinite(kilobytes)) {
      current.sizeKb = kilobytes;
      current.sizeAt = now();
    }
  });
}
