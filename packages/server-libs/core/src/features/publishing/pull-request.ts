/*
 * Create pull request, for a local story's branch. A session hands over the PR's title and body with
 * `once-upon pr-draft` (kept as the story's pr-draft.json). The page's button asks where the branch stands on
 * GitHub (prView), and on the reviewer's own click in its confirm box pushes it (pushBranch), then opens GitHub's
 * compare page with the title and body filled in. The PR itself is made there, by the reviewer: nothing here runs
 * `gh pr create`, and gh is only asked (read-only) whether the branch already has an open PR.
 *
 * The push is a plain `git push -u origin <branch>` with the reviewer's own git login. It never forces: a branch
 * whose GitHub copy has commits this checkout doesn't is reported as diverged and not pushed.
 *
 * aheadOf counts the local commits origin's copy lacks (`git ls-remote` and `git rev-list --count`, no fetch), for the
 * page's "N commits ahead" and the board's PR card.
 */
import { FULL_SHA_RE } from '@once-upon-a-diff/terms/patterns';
import { github } from '@once-upon-a-diff/foundation/gh';
import {
  commitLog,
  defaultBranchOf,
  isAncestorAsync,
  remoteBranchSha,
  revParse,
  runGitAsync,
  gitPush,
  setUpstream,
} from '@once-upon-a-diff/adapters/git';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { storyRepo } from '@once-upon-a-diff/stories/meta';
import type { PrDraft, PrView } from '@once-upon-a-diff/contracts/types';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

const LS_REMOTE_MS = 20000;

/** A git ref for this checkout's branch, or null when it has none. */
function headOf(repoPath: string, branch: string): string | null {
  try {
    return revParse(repoPath, `refs/heads/${branch}`) || null;
  } catch {
    return null;
  }
}

function hasRemoteBranch(repoPath: string, name: string): boolean {
  try {
    return !!revParse(repoPath, `refs/remotes/origin/${name}`);
  } catch {
    return false;
  }
}

/** The story's base as a branch on origin (origin/develop, develop), or null for a commit or an expression. */
export function namedBase(repoPath: string, base: string | undefined): string | null {
  if (!base || FULL_SHA_RE.test(base)) {
    return null;
  }
  const name = base.replace(/^refs\/remotes\/origin\/|^refs\/heads\/|^origin\//, '');
  return hasRemoteBranch(repoPath, name) ? name : null;
}

/**
 * How a branch that is not a fast-forward of origin's tip stands: `'behind'` when this checkout's head is already in origin's
 * history, or origin's tip isn't fetched here and this head has no commit of its own (GitHub's Update branch, a Dependabot rebase, a push from another checkout: a
 * pull fixes it, a force would drop their commits), `'diverged'` only when both sides have commits the other lacks.
 */
async function behindOrDiverged(
  repoPath: string,
  remoteSha: string,
  headSha: string,
): Promise<'behind' | 'diverged'> {
  if (await isAncestorAsync(repoPath, headSha, remoteSha)) {
    return 'behind';
  }
  const known = await runGitAsync(repoPath, ['cat-file', '-e', `${remoteSha}^{commit}`]);
  if (known.code === 0) {
    return 'diverged';
  }
  // origin's tip isn't fetched: diverged only if this head has commits of its own that no origin branch here holds
  const own = await runGitAsync(repoPath, [
    'rev-list',
    '--count',
    headSha,
    '--not',
    '--remotes=origin',
  ]);
  return own.code === 0 && Number(own.stdout.trim()) > 0 ? 'diverged' : 'behind';
}

/** Where origin's copy of the branch stands against the local one, and what a push would send. */
async function remoteOf(
  repoPath: string,
  branch: string,
  headSha: string,
): Promise<Pick<PrView, 'remote' | 'to_push'>> {
  const listed = await remoteBranchSha(repoPath, branch, LS_REMOTE_MS);
  if (!listed.ok) {
    return { remote: { state: 'unreachable', sha: null, error: listed.error }, to_push: [] };
  }
  const remoteSha = listed.sha;
  if (!remoteSha) {
    // not on GitHub yet: the push sends what no origin branch has
    const toPush = commitLog(repoPath, [headSha, '--not', '--remotes=origin']);
    return { remote: { state: 'missing', sha: null }, to_push: toPush };
  }
  if (remoteSha === headSha) {
    return { remote: { state: 'same', sha: remoteSha }, to_push: [] };
  }
  if (!(await isAncestorAsync(repoPath, remoteSha, headSha))) {
    // a plain push would be refused: behind (pull first) or rewritten (diverged)
    return {
      remote: { state: await behindOrDiverged(repoPath, remoteSha, headSha), sha: remoteSha },
      to_push: [],
    };
  }
  return {
    remote: { state: 'ahead', sha: remoteSha },
    to_push: commitLog(repoPath, [`${remoteSha}..${headSha}`]),
  };
}

/** The branch's open PR, from a read-only gh call, or null (none, or gh couldn't say). */
async function openPull(repo: string, branch: string): Promise<PrView['pull']> {
  try {
    const found = await github.openPulls(repo, branch);
    if (!found.length) {
      return null;
    }
    const { number, url, createdAt } = found[0];
    return createdAt ? { number, url, created_at: createdAt } : { number, url };
  } catch {
    return null;
  }
}

const baseOf = (repoPath: string, meta: StoryMeta, draft: PrDraft | null): string =>
  (draft && draft.base) || namedBase(repoPath, meta.base) || (defaultBranchOf(repoPath) ?? 'main');

/** Where a local story's branch stands, for the page's Create pull request box. */
export async function prView(meta: StoryMeta, draft: PrDraft | null): Promise<PrView> {
  const repoPath = gitDirOf(meta);
  const repo = storyRepo(meta);
  const branch = meta.branch || null;
  const base = baseOf(repoPath, meta, draft);
  const headSha = branch ? headOf(repoPath, branch) : null;
  const view: PrView = {
    repo,
    branch,
    base,
    head_sha: headSha,
    remote: { state: 'unreachable', sha: null },
    to_push: [],
    draft,
    pull: null,
  };
  if (!branch || !headSha) {
    view.remote.error = branch
      ? `the branch ${branch} isn't in this checkout any more`
      : 'the story was made on a detached HEAD, so it has no branch to open a PR from';
    return view;
  }
  const [remote, pull] = await Promise.all([
    remoteOf(repoPath, branch, headSha),
    repo ? openPull(repo, branch) : Promise.resolve(null),
  ]);
  return { ...view, ...remote, pull };
}

/** Why a push can't go ahead, or null when it can. expectedSha is the commit the confirm box showed. */
export function pushBlocker(view: PrView, expectedSha: unknown): string | null {
  if (!view.branch || !view.head_sha) {
    return view.remote.error || 'no branch to push';
  }
  if (view.branch === view.base) {
    return `${view.branch} is the base branch: a pull request needs a branch of its own, so it isn't pushed from here.`;
  }
  if (expectedSha !== view.head_sha) {
    return `${view.branch} moved since the box opened. Look again before pushing.`;
  }
  if (view.remote.state === 'behind') {
    return `GitHub's ${view.branch} is ahead of this checkout: pull first, there is nothing here to push.`;
  }
  if (view.remote.state === 'diverged') {
    return `GitHub's ${view.branch} has commits this checkout doesn't, so a push would be refused. Pull them first.`;
  }
  if (view.remote.state === 'unreachable') {
    return `Couldn't reach origin: ${view.remote.error}`;
  }
  return null;
}

/**
 * The push of a branch to origin, never forced: the branch ref with `-u`, or with `sha` exactly that commit
 * (`<sha>:refs/heads/<branch>`, a storyless review's shown head), so a commit made since the check can't go out with it.
 * A sha has no local branch to track, so the push sets no upstream: pushWith sets it after.
 */
export function branchPushArgs(branch: string, sha: string | null): string[] {
  if (sha) {
    return ['push', 'origin', `${sha}:refs/heads/${branch}`];
  }
  return ['push', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`];
}

/** git push -u origin <branch> (or `sha` only: branchPushArgs): never forced. Resolves to git's own lines; rejects with them when it fails. */
export async function pushBranch(
  repoPath: string,
  branch: string,
  sha: string | null = null,
): Promise<string> {
  const output = await gitPush(repoPath, branchPushArgs(branch, sha));
  // After a sha push, make origin/<branch> the branch's upstream, with no push, as `-u` would have: the fix-round relay
  // tells an author that a branch with an upstream holding its tip is pushed (new commit, not an amend).
  if (sha) {
    await setUpstream(repoPath, branch);
  }
  return output;
}

/**
 * How many commits the local branch has that origin's copy lacks, from `git ls-remote` and `git rev-list --count`
 * without fetching: 0 when they match, `'diverged'` when origin answered with a tip this checkout does not have as an
 * ancestor of its head (a push would be refused over it: a rebase or a force-push elsewhere), and null when it can't be said
 * (origin unreachable, no such branch there or here, or git failed to count).
 */
export async function aheadOf(
  repoPath: string,
  branch: string,
): Promise<number | 'diverged' | null> {
  const headSha = headOf(repoPath, branch);
  if (!headSha) {
    return null;
  }
  const listed = await remoteBranchSha(repoPath, branch, LS_REMOTE_MS);
  const remoteSha = listed.ok ? listed.sha : null;
  if (!remoteSha) {
    return null;
  }
  if (remoteSha === headSha) {
    return 0;
  }
  if (!(await isAncestorAsync(repoPath, remoteSha, headSha))) {
    // behind or unfetched is no news (a pull, not a push); only a rewrite is 'diverged'
    return (await behindOrDiverged(repoPath, remoteSha, headSha)) === 'behind' ? 0 : 'diverged';
  }
  const counted = await runGitAsync(repoPath, ['rev-list', '--count', `${remoteSha}..${headSha}`]);
  const count = Number(counted.stdout.trim());
  return counted.code === 0 && Number.isInteger(count) ? count : null;
}
