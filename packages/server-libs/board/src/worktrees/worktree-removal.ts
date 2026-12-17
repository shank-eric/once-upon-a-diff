import { gitVia, parseWorktreeEntries } from '@once-upon-a-diff/adapters/git';
import type { RunResult, Runner } from '@once-upon-a-diff/adapters/os';
import { shortSha } from '@once-upon-a-diff/terms/text';
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { WorktreeFacts } from './worktrees.ts';

/** `git worktree remove` deletes node_modules too, which can take minutes: a kill partway leaves half a folder, so the limit is long. */
export const REMOVE_MS = 30 * 60 * 1000;
export const SHORT_MS = 10000;

/** A word for a shell: single-quoted, so a path with spaces or commas pastes right. */
export const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

/** What git says about a worktree after it refused to be removed: edits git would lose, or a lock. */
export interface RemovalState {
  dirty: boolean;
  locked: boolean;
}

/**
 * Asks git why a removal failed: `git status` lists modified or untracked files (what `worktree remove` refuses), and
 * `git worktree list --porcelain` says whether the worktree is locked. A question git can't answer counts as no.
 */
export async function removalState(
  run: Runner,
  main: string,
  worktree: string,
): Promise<RemovalState> {
  const status = await gitVia(
    run,
    worktree,
    ['status', '--porcelain', '--untracked-files=all'],
    SHORT_MS,
  );
  const listed = await gitVia(run, main, ['worktree', 'list', '--porcelain'], SHORT_MS);
  return {
    dirty: status.code === 0 && status.stdout.trim() !== '',
    locked:
      listed.code === 0 &&
      parseWorktreeEntries(listed.stdout).some((entry) => entry.path === worktree && entry.locked),
  };
}

/** What went wrong with a removal, in words: a timeout, a dirty or locked worktree (from `state`), or git's own line. */
export function removalError(result: RunResult, state: RemovalState): string {
  if (result.timedOut) {
    return `git worktree remove did not finish in ${REMOVE_MS / 60000} minutes and was stopped; the folder may be partly deleted`;
  }
  // git checks the lock first
  if (state.locked) {
    return 'git refused: the worktree is locked';
  }
  if (state.dirty) {
    return 'git refused: the worktree has modified or untracked files';
  }
  const first = (result.stderr || '')
    .trim()
    .split('\n')
    .find((line) => line.trim());
  return first
    ? `git refused: ${first.replace(/^(fatal|error): /, '')}`
    : 'git worktree remove failed';
}

/** The line that brings back the commits: the branch, or for a detached HEAD a branch made at its commit. */
export function restoreLine(facts: WorktreeFacts, sha: string | null): string {
  if (!sha) {
    return '';
  }
  const name = facts.branch ?? `restored-${shortSha(sha)}`;
  return `git -C ${shellQuote(facts.main)} branch ${shellQuote(name)} ${shellQuote(sha)}`;
}

export function forgetOnCards(
  backlog: Pick<BacklogStore, 'items' | 'unlink'> | undefined,
  dir: string,
): void {
  for (const card of storedOn(backlog, dir)) {
    try {
      backlog?.unlink(card.id, dir, 'clean-up');
    } catch {
      // the folder is gone either way
    }
  }
}

function storedOn(backlog: Pick<BacklogStore, 'items'> | undefined, dir: string) {
  try {
    return backlog?.items().filter((one) => one.worktree === dir) ?? [];
  } catch {
    return [];
  }
}
