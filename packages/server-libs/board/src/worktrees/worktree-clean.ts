/**
 * Clean up: the board's one write to your checkouts, on a click. It removes a worktree's folder with `git worktree
 * remove` (never --force, so git itself also refuses a dirty or locked one) and, only when the branch is merged into the
 * default branch (or the main checkout's own branch built on it), deletes the branch with `git branch -d`.
 *
 * The page sends a path and what its confirm said, nothing else of substance. Before anything runs the bridge:
 *   1. finds the path in the scanner's own list (a path git does not list as a linked worktree is a 404)
 *   2. looks at that worktree again now: facts worked out fresh, the status taken afresh (a timeout is "not known")
 *   3. runs the same `judge` the board used, with who is working in it as of now; any reason to keep it is a 409.
 *      A detached HEAD that no branch reaches is one: removing it would drop its commits
 *   4. for a superseded worktree, wants ack "superseded", which the page sends only after its confirm said so
 *   5. for ignored files that cannot be rebuilt (.env, *.local.json), wants ack "ignored-files" and the names the confirm
 *      showed: a name the page did not show is a 409
 *   6. moves each story folder in its .once-upon/ to the once-upon home (worktree-story-move.ts); one that cannot go is a 409
 *      and the folder is untouched. A local story is given the repo and checkout it lacks; anything in .once-upon/ that
 *      was neither moved nor confirmed is a 409 too
 *   7. never deletes a branch of a repo on the keep list (everfi-frontend is always on it), a default branch, or one
 *      that is not merged
 * It writes the attempt, with the line that restores the branch, to <home>/worktree-cleanups.jsonl before it runs
 * git, and the outcome after. A removal that fails or times out is not retried: the worktree is marked "needs
 * attention" and Clean up is not offered for it again.
 */
import path from 'node:path';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { judge } from './worktrees.ts';
import { gitVia, parseWorktreeEntries } from '@once-upon-a-diff/adapters/git';
import { runCommand } from '@once-upon-a-diff/adapters/os';
import type { JudgeContext, WorktreeFacts, WorktreeScanner } from './worktrees.ts';
import type { RunResult, Runner } from '@once-upon-a-diff/adapters/os';
import { ensureDir, appendText } from '@once-upon-a-diff/adapters/stores/fs/files';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { trackedInStories, unaccountedStories } from './worktree-stories.ts';
import { moveStories } from './worktree-story-move.ts';

/** `git worktree remove` deletes node_modules too, which can take minutes: a kill partway leaves half a folder, so the limit is long. */
const REMOVE_MS = 30 * 60 * 1000;
const SHORT_MS = 10000;

export interface CleanInput {
  scanner: WorktreeScanner;
  /** the folder to clean up, as the page named it */
  dir: string;
  /** what the page's confirm said: "superseded", "ignored-files" */
  ack: string[];
  /** the ignored files the confirm named */
  seen?: string[];
  /** who is working in it and what its PR says, as of now */
  contextOf: (facts: WorktreeFacts) => Promise<Omit<JudgeContext, 'keepBranches' | 'now'>>;
  keepBranches: string[];
  home: string;
  run?: Runner;
  now?: () => number;
}

export interface CleanResult {
  removed: string;
  /** the ids of the stories moved to the once-upon home before the folder went */
  stories: string[];
  /** the branch that was deleted, with the sha to restore it from; null when it was kept */
  branch: { name: string; sha: string; restore: string } | null;
  /** why a branch that was to be deleted was kept (git refused) */
  note: string | null;
}

/** Paths being cleaned right now, so a second click waits out the first. */
const inFlight = new Set<string>();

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
function restoreLine(facts: WorktreeFacts, sha: string | null): string {
  if (!sha) {
    return '';
  }
  const name = facts.branch ?? `restored-${shortSha(sha)}`;
  return `git -C ${shellQuote(facts.main)} branch ${shellQuote(name)} ${shellQuote(sha)}`;
}

function log(home: string, now: () => number, entry: Record<string, unknown>): void {
  try {
    ensureDir(home);
    appendText(
      path.join(home, 'worktree-cleanups.jsonl'),
      JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + '\n',
    );
  } catch {
    /* the log is a convenience */
  }
}

type Judged = ReturnType<typeof judge>;

/** Refuses a worktree that is not removable, or whose confirmations (superseded work, ignored files) are missing or out of date. */
function refuseUnlessConfirmed(judged: Judged, input: CleanInput): void {
  if (!judged.removable) {
    throw new BoardError(409, `not cleaned up: ${judged.keep.join(', ')}`);
  }
  const supersededAck = input.ack.includes('superseded');
  if (judged.verdict === 'superseded' && !supersededAck) {
    throw new BoardError(
      409,
      'this work is only superseded (the main line has a copy of each commit): confirm that first',
    );
  }
  if (judged.verdict !== 'superseded' && supersededAck) {
    throw new BoardError(409, 'the worktree is no longer only superseded: look at it again');
  }
  const shown = new Set(input.seen ?? []);
  const confirmed =
    input.ack.includes('ignored-files') && judged.ignored.every((name) => shown.has(name));
  if (judged.ignored.length && !confirmed) {
    throw new BoardError(
      409,
      `these ignored files would be deleted with the folder, so confirm them first: ${judged.ignored.join(', ')}`,
    );
  }
}

/** Why `git worktree remove` failed: its own words, or what the worktree's state says (a timeout looks at nothing). */
async function removalFailure(
  run: Runner,
  facts: WorktreeFacts,
  removed: RunResult,
): Promise<string> {
  return removalError(
    removed,
    removed.timedOut
      ? { dirty: false, locked: false }
      : await removalState(run, facts.main, facts.path),
  );
}

/** What the answer to a failed removal says of the stories already moved: they are in the home and open. */
function storiesNote(stories: string[]): string {
  if (!stories.length) {
    return '';
  }
  const count = `${stories.length} ${stories.length === 1 ? 'story' : 'stories'}`;
  return ` The ${count} (${stories.join(', ')}) ${stories.length === 1 ? 'was' : 'were'} moved to your once-upon home and still ${stories.length === 1 ? 'opens' : 'open'} there.`;
}

/** Deletes the removed worktree's branch when git agrees it is merged, keeping the line that brings it back; a note when git would not. */
async function deleteBranch(
  run: Runner,
  facts: WorktreeFacts,
): Promise<{ branch: CleanResult['branch']; note: string | null }> {
  if (!facts.branch || facts.branch.startsWith('-')) {
    return { branch: null, note: null };
  }
  // the tip as it is now, captured before the delete (git's own message only has a short sha)
  const tip = await gitVia(
    run,
    facts.main,
    ['rev-parse', '--verify', '--quiet', `refs/heads/${facts.branch}`],
    SHORT_MS,
  );
  const tipSha = tip.code === 0 ? tip.stdout.trim() : '';
  const deleted = tipSha
    ? await gitVia(run, facts.main, ['branch', '-d', '--', facts.branch], SHORT_MS)
    : null;
  if (deleted && deleted.code === 0) {
    return {
      branch: {
        name: facts.branch,
        sha: tipSha,
        restore: `git -C ${shellQuote(facts.main)} branch ${shellQuote(facts.branch)} ${shellQuote(tipSha)}`,
      },
      note: null,
    };
  }
  return {
    branch: null,
    note: 'git would not delete the branch (it is not merged as git sees it), so it was kept',
  };
}

export async function cleanWorktree(input: CleanInput): Promise<CleanResult> {
  const run = input.run ?? runCommand;
  const now = input.now ?? Date.now;
  const listed = input.scanner.find(input.dir);
  if (!listed) {
    throw new BoardError(404, 'the board does not list a worktree there');
  }
  if (inFlight.has(listed.path)) {
    throw new BoardError(409, 'that worktree is already being cleaned up');
  }
  inFlight.add(listed.path);
  try {
    const facts = await input.scanner.refreshOne(listed.path);
    if (!facts) {
      throw new BoardError(409, 'git no longer lists that worktree');
    }
    const judged = judge(facts, {
      ...(await input.contextOf(facts)),
      keepBranches: input.keepBranches,
      now: now(),
    });
    refuseUnlessConfirmed(judged, input);
    const tracked = await trackedInStories(run, facts.path);
    const stories = moveStories(input.home, facts.path, judged.stories, {
      repo: facts.repo,
      checkout: facts.main,
      tracked,
    });
    const unseen = unaccountedStories(facts.path, stories, [...judged.ignored, ...tracked]);
    if (unseen.length) {
      throw new BoardError(
        409,
        `${unseen.join(', ')} appeared in .once-upon/ after the status was read, and was not moved or confirmed: look at the worktree again.${storiesNote(stories)}`,
      );
    }
    const sha = facts.head;
    const base = {
      path: facts.path,
      repo: facts.repo,
      branch: facts.branch,
      head: sha,
      verdict: judged.verdict,
      ignored: judged.ignored,
      stories,
      restore: restoreLine(facts, sha),
    };
    log(input.home, now, { ...base, phase: 'attempt' });
    const removed = await gitVia(run, facts.main, ['worktree', 'remove', facts.path], REMOVE_MS);
    if (removed.code !== 0) {
      const error = await removalFailure(run, facts, removed);
      log(input.home, now, { ...base, phase: 'failed', error });
      input.scanner.markAttention(facts.path, error);
      throw new BoardError(
        409,
        `${error}. It is marked as needing attention and was not retried.${storiesNote(stories)}`,
      );
    }
    const { branch, note } = judged.deletes_branch
      ? await deleteBranch(run, facts)
      : { branch: null, note: null };
    log(input.home, now, { ...base, phase: 'removed', branch_deleted: !!branch });
    input.scanner.forget(facts.path);
    return { removed: facts.path, stories, branch, note };
  } finally {
    inFlight.delete(listed.path);
  }
}
