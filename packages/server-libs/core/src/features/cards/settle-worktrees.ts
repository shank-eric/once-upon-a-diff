/* Whether a card has a linked worktree on disk (C3 never closes it): the path it stores, or one `git worktree list` has on its branch. */
import { existsSync, realpathSync } from 'node:fs';
import {
  parseWorktreeEntries,
  worktreeList,
  type WorktreeEntry,
} from '@once-upon-a-diff/adapters/git';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';

/** The worktrees of a checkout's repo (the main one first), null when git cannot list them. */
export type WorktreeListing = (checkout: string) => WorktreeEntry[] | null;

export function listWorktrees(checkout: string): WorktreeEntry[] | null {
  try {
    return parseWorktreeEntries(worktreeList(checkout));
  } catch {
    return null;
  }
}

const real = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

/** Why a worktree blocks closing the card, or null when none does. A main checkout never counts; a listing that failed does (it cannot say). */
export function worktreeBlock(
  item: BacklogItem,
  checkouts: string[],
  list: WorktreeListing,
): string | null {
  const listings = checkouts.map((checkout) => ({ checkout, entries: list(checkout) }));
  const failed = listings.find((one) => !one.entries);
  if (failed) {
    return `git could not list the worktrees of ${failed.checkout}`;
  }
  const entries = listings.flatMap((one) => one.entries ?? []);
  const mains = new Set([
    ...checkouts.map(real),
    ...listings.flatMap((one) => (one.entries?.[0] ? [real(one.entries[0].path)] : [])),
  ]);
  const stored = item.worktree;
  if (stored && existsSync(stored) && !mains.has(real(stored))) {
    return `its worktree ${stored} is on disk`;
  }
  const own = entries.find(
    (one) =>
      !!item.branch &&
      one.branch === item.branch &&
      !mains.has(real(one.path)) &&
      !one.prunable &&
      existsSync(one.path),
  );
  return own ? `a worktree on its branch, ${own.path}, is on disk` : null;
}
