import { checkoutFor, checkoutRoot, remoteNamed } from '@once-upon-a-diff/foundation/repos';
import {
  forgetMissingWorktree,
  hasLocalBranch,
  parseWorktreeEntries,
  remoteUrl,
  worktreeAdd,
  worktreeList,
} from '@once-upon-a-diff/adapters/git';
import { attachedTo } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { existsSync } from 'node:fs';
import type { DispatchRole, Item } from './dispatch-input.ts';

/** True when `dir` is a checkout whose origin, on any host (GitHub, Azure DevOps, https or ssh), names `repo`. */
function isCheckoutOf(dir: string, repo: string): boolean {
  try {
    checkoutRoot(dir);
    return remoteNamed(remoteUrl(dir), repo);
  } catch {
    return false;
  }
}

/**
 * The folder the card's checkout is found from: `cwd` only when its origin names the card's repo (a checkout with another
 * origin, or none, is not the card's), else the checkout checkouts.json (or checkout_dirs) knows for the card's repo, else
 * a refusal. A card with no repo keeps `cwd`.
 */
export function checkoutDir(home: string, item: Item, cwd: string): string {
  if (!item.repo || isCheckoutOf(cwd, item.repo)) {
    return cwd;
  }
  const known = checkoutFor(home, item.repo);
  if (!known) {
    throw new Error(
      `no checkout known for ${item.repo}: run once-upon from a checkout of it, or open it once so checkouts.json has it`,
    );
  }
  return known;
}

/**
 * The roles that run in the card's worktree and are not the author, which makes its own (a plan or build's brief says how): the
 * fixer and storyteller write there and the critic reads it. A helper is left out: its brief names no worktree.
 */
export const RUNS_IN_CARD_WORKTREE: ReadonlySet<DispatchRole> = new Set([
  'fixer',
  'storyteller',
  'critic',
]);

/** The branch and repo the card's work is recorded on (its attach, else what its start recorded). */
const recordedBranch = (item: Item): string | null =>
  attachedTo(item)?.branch ?? item.branch ?? null;

/** What the card's record disagrees with `branch` and `item.repo` about, or null: one fact for the path, the brief and the checkout. */
function recordSplit(item: Item, branch: string): string | null {
  const recorded = recordedBranch(item);
  if (!recorded) {
    return `${item.id} has no recorded branch, so its worktree cannot be recreated: attach the card to its branch first`;
  }
  if (recorded !== branch) {
    return `${item.id}'s recorded branch ${recorded} is not ${branch}, the branch this dispatch names for its path and brief: fix the card's branch (once-upon backlog branch ${item.id} NAME) first`;
  }
  const attachedRepo = attachedTo(item)?.repo;
  if (attachedRepo && attachedRepo !== item.repo) {
    return `${item.id} is attached to ${attachedRepo} but is a card of ${item.repo}, whose checkout is the one used: fix the card's repo first`;
  }
  return null;
}

/** Where git has the branch checked out, from `git worktree list` (null when nowhere or unreadable). */
export function checkedOutAt(main: string, branch: string): string | null {
  try {
    return (
      parseWorktreeEntries(worktreeList(main)).find((entry) => entry.branch === branch)?.path ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * A fixer, critic or storyteller (the readers get the same, so the brief's path always exists) whose worktree folder is gone gets
 * it back: `git worktree add <path> <branch>` from the repo's known checkout, on the same `branch` the path and brief name. Every
 * input is a recorded fact: no recorded branch, a record that differs from `branch`, or no local branch of that name refuses
 * before anything is made (no fetch, no new branch from a guessed base). A folder that is there is left alone for the worktree
 * check to judge; a folder git still registers but that is gone is forgotten first.
 */
export function recreateMissingWorktree(facts: {
  item: Item;
  main: string;
  worktree: string;
  branch: string;
}): void {
  const { item, main, worktree, branch } = facts;
  if (existsSync(worktree)) {
    return;
  }
  const split = recordSplit(item, branch);
  if (split) {
    throw new Error(split);
  }
  if (!hasLocalBranch(main, branch)) {
    throw new Error(
      `the worktree ${worktree} is gone and ${item.id}'s recorded branch ${branch} is not a local branch of ${main}: restore the branch (nothing is fetched or guessed)`,
    );
  }
  forgetMissingWorktree(main, worktree);
  try {
    worktreeAdd(main, worktree, branch);
  } catch (err) {
    const elsewhere = checkedOutAt(main, branch);
    const where = elsewhere ? ` (git has ${branch} checked out at ${elsewhere})` : '';
    throw new Error(
      `could not recreate the worktree ${worktree} on ${branch}${where}: ${(err as Error).message}`,
    );
  }
}
