/* Whether a card has a linked worktree on disk (C3 never closes it): the path it stores, or one `git worktree list` has on its branch. */
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  isMainCheckout,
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

export const real = (dir: string): string => {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
};

/** A path as git writes it, also for a folder that is gone (its parent's real path and its name). */
export const resolved = (dir: string): string =>
  existsSync(dir) ? real(dir) : path.join(real(path.dirname(dir)), path.basename(dir));

/** Whether a folder is a repo's main checkout: the first entry of a git list (a recorded checkout may be a linked worktree), or a folder whose git dir is the common one. */
export const isMainFolder = (dir: string, lists: WorktreeEntry[][]): boolean =>
  lists.some((list) => !!list[0] && real(list[0].path) === resolved(dir)) ||
  (existsSync(dir) && isMainCheckout(dir));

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
  const lists = listings.map((one) => one.entries ?? []);
  const stored = item.worktree;
  if (stored && existsSync(stored) && !isMainFolder(stored, lists)) {
    return `its worktree ${stored} is on disk`;
  }
  const own = lists
    .flat()
    .find(
      (one) =>
        !!item.branch &&
        one.branch === item.branch &&
        !isMainFolder(one.path, lists) &&
        !one.prunable &&
        existsSync(one.path),
    );
  return own ? `a worktree on its branch, ${own.path}, is on disk` : null;
}
