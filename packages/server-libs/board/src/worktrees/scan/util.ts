import { statSync } from 'node:fs';
import type { RunResult } from '@once-upon-a-diff/adapters/os';
import type { WorktreeEntry } from '@once-upon-a-diff/adapters/git';
import type { WorktreeFacts } from '../worktree-facts.ts';

export const SHORT_MS = 5000;
export const STATUS_MS = 15000;
export const SIZE_MS = 120000;
/** how long a scan's answers are kept before the next scan starts (it waits at least three times the last scan's length) */
export const REFRESH_MS = 60 * 1000;
export const DISCOVER_MS = 10 * 60 * 1000;
export const STATUS_TTL_MS = 5 * 60 * 1000;
export const SIZE_TTL_MS = 60 * 60 * 1000;

export const MAX_CHERRY = 300;

/** Runs `fn` over `items`, at most `size` at once. */
export async function pool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await work(item).catch(() => undefined);
      }
    }),
  );
}

/** The branch a ref names (`refs/heads/x` or `refs/remotes/origin/x`). */
export const branchOfRef = (ref: string): string =>
  ref.replace(/^refs\/(heads|remotes\/origin)\//, '');

export const finiteOrNull = (value: number): number | null =>
  Number.isFinite(value) ? value : null;

/** The status an earlier scan saved: kept only once a status confirmed it (what an earlier bridge saved is not a clean or dirty answer). */
function savedStatus(before: WorktreeFacts | undefined) {
  if (!before || before.loaded) {
    return { modified: null, untracked: null, statusAt: null, ignored: [], stories: [] };
  }
  return {
    modified: before.modified ?? null,
    untracked: before.untracked ?? null,
    statusAt: before.statusAt ?? null,
    ignored: before.ignored ?? [],
    stories: before.stories ?? [],
  };
}

export function savedFacts(before: WorktreeFacts | undefined) {
  return {
    ...savedStatus(before),
    statusHead: before?.statusHead ?? null,
    sizeKb: before?.sizeKb ?? null,
    sizeAt: before?.sizeAt ?? null,
    ...(before?.attention ? { attention: before.attention } : {}),
  };
}

/** When a folder was created, null when the platform does not say or the folder is gone. */
export function birthOf(dir: string): number | null {
  try {
    return statSync(dir).birthtimeMs || null;
  } catch {
    return null;
  }
}

/** A check that timed out keeps the last answer for the same tip: a branch must not read unknown for one scan. */
export function keptOutcome(
  before: WorktreeFacts | undefined,
  tip: string | null,
): { merged: boolean; superseded: boolean } | null {
  return before && before.head === tip && before.merged !== null && before.superseded !== null
    ? { merged: before.merged, superseded: before.superseded }
    : null;
}

export const refOf = (entry: WorktreeEntry): string =>
  entry.branch && !entry.detached ? `refs/heads/${entry.branch}` : 'HEAD';

export function commitMs(date: RunResult): number | null {
  const seconds = date.code === 0 ? Number(date.stdout.trim()) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export const unpushedCount = (unpushed: RunResult): number | null =>
  unpushed.code === 0 ? finiteOrNull(Number.parseInt(unpushed.stdout)) : null;
