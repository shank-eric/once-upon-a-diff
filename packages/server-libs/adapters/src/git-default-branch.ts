import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { runGit, runGitAsync } from './git-run.ts';
import type { GitAsync } from './git-run.ts';
import { revParse } from './git-refs.ts';

/** branchName without blocking the bridge: the current branch, null when HEAD is detached or the folder isn't a repo. */
export async function branchNameAsync(repo: string, timeout?: number): Promise<string | null> {
  const out = await runGitAsync(repo, ['symbolic-ref', '--short', 'HEAD'], { timeout });
  return out.code === 0 && out.stdout.trim() ? out.stdout.trim() : null;
}

/** A repo's default branch and the full ref that holds it: `refs/remotes/origin/<name>` or, for a repo with no such origin branch, `refs/heads/<name>`. */
export interface DefaultBranch {
  name: string;
  ref: string;
}

const originRef = (name: string): string => `refs/remotes/origin/${name}`;
const headRef = (name: string): string => `refs/heads/${name}`;

/** Whether a ref is origin's copy of a branch (see originRef). */
export const isOriginRef = (ref: string): boolean => ref.startsWith('refs/remotes/origin/');

/**
 * The refs a comparison against the default branch reads: the local head first (a lagging origin one cannot widen a diff;
 * here local main runs ahead of origin's), then the resolved ref, once when they are the same.
 */
export const defaultBranchBases = (found: DefaultBranch): string[] => [
  ...new Set([headRef(found.name), found.ref]),
];

/** The refs to look for, in order: every name's origin ref, then every name's local one. `init` is git's `init.defaultBranch`. */
const defaultBranchRefs = (init: string): DefaultBranch[] => {
  const names = defaultBranchCandidates(init || null);
  return [
    ...names.map((name) => ({ name, ref: originRef(name) })),
    ...names.map((name) => ({ name, ref: headRef(name) })),
  ];
};

const nameOfOriginHead = (out: string): string => out.trim().replace(/^origin\//, '');

/**
 * The one default-branch resolver: refs/remotes/origin/HEAD, else git's `init.defaultBranch`, else main or master, the
 * first that exists as an origin ref, then as a local branch; null when none. `ref` is the ref found, so a caller that
 * reads the branch never builds an origin ref that is not there.
 */
export function defaultBranchRefOf(repo: string): DefaultBranch | null {
  try {
    const named = nameOfOriginHead(
      runGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    );
    if (named && revParse(repo, originRef(named))) {
      return { name: named, ref: originRef(named) };
    }
  } catch {
    /* origin/HEAD isn't set, or names a branch that is gone: look for the usual names */
  }
  let init = '';
  try {
    init = runGit(repo, ['config', '--get', 'init.defaultBranch'], { quiet: true }).trim();
  } catch {
    /* none configured */
  }
  return (
    defaultBranchRefs(init).find(({ ref }) => {
      try {
        return !!revParse(repo, ref);
      } catch {
        return false; // not there
      }
    }) ?? null
  );
}

/** The default branch's name (see defaultBranchRefOf), or null. */
export const defaultBranchOf = (repo: string): string | null =>
  defaultBranchRefOf(repo)?.name ?? null;

const refExists = async (repo: string, ref: string, run: GitAsync): Promise<boolean> => {
  const out = await run(repo, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${ref}^{commit}`,
  ]);
  return out.code === 0 && !!out.stdout.trim();
};

/**
 * defaultBranchRefOf without blocking the bridge: the same answer through runGitAsync. The board's watcher asks this for every
 * local story's checkout each window, which as `spawnSync` held the event loop for seconds (a build's collectWorks).
 */
export async function defaultBranchRefOfAsync(
  repo: string,
  run: GitAsync = runGitAsync,
): Promise<DefaultBranch | null> {
  const head = await run(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const named = head.code === 0 ? nameOfOriginHead(head.stdout) : '';
  if (named && (await refExists(repo, originRef(named), run))) {
    return { name: named, ref: originRef(named) };
  }
  const configured = await run(repo, ['config', '--get', 'init.defaultBranch']);
  for (const found of defaultBranchRefs(configured.code === 0 ? configured.stdout.trim() : '')) {
    if (await refExists(repo, found.ref, run)) {
      return found;
    }
  }
  return null;
}

/** defaultBranchOf through runGitAsync, or through the `run` given (the board scanner's own runner, with its flags and timeout). */
export async function defaultBranchOfAsync(
  repo: string,
  run: GitAsync = runGitAsync,
): Promise<string | null> {
  return (await defaultBranchRefOfAsync(repo, run))?.name ?? null;
}

/** The URL of the checkout's `origin` remote (throws when there is none). */
export const remoteUrl = (dir: string): string =>
  runGit(dir, ['remote', 'get-url', 'origin'], { quiet: true });

/**
 * The full sha of a commit the checkout has (a short sha, a ref), or null when it is not one of this repo's. With
 * `timeoutMs` a git that takes longer is killed and counts as null.
 */
export function commitOf(repo: string, ref: string, timeoutMs?: number): string | null {
  try {
    return (
      runGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], {
        quiet: true,
        timeoutMs,
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * `commitOf` without blocking the bridge: the commit a ref names (null when git has no such ref), and whether git was
 * killed for running past the timeout (then the null says nothing about the ref).
 */
export async function commitOfAsync(
  repo: string,
  ref: string,
  timeout = 3000,
): Promise<{ tip: string | null; killed: boolean }> {
  const out = await runGitAsync(
    repo,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
    { timeout },
  );
  return {
    tip: out.code === 0 ? out.stdout.trim() || null : null,
    killed: out.killed === true,
  };
}

/** What git says of a ref: its commit, `missing` only for git's own answer (exit 1 of `rev-parse --verify --quiet`), `failed` for anything else (a kill, a spawn failure, exit 128). */
export type RefState = { state: 'tip'; oid: string } | { state: 'missing' | 'failed' };

export async function refStateAsync(repo: string, ref: string, timeout = 3000): Promise<RefState> {
  const out = await runGitAsync(
    repo,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
    { timeout },
  );
  if (out.killed) {
    return { state: 'failed' };
  }
  if (out.code === 0) {
    const oid = out.stdout.trim();
    return oid ? { state: 'tip', oid } : { state: 'failed' };
  }
  return { state: out.code === 1 ? 'missing' : 'failed' };
}

/** The newest reflog entry of a ref: the commit it set and git's message for it (`update by push` after a push, `fetch ...` after a fetch). `entry` is null when the ref has no reflog; `failed` when git could not say. */
export async function newestReflogAsync(
  repo: string,
  ref: string,
  timeout = 3000,
): Promise<{ entry: { oid: string; message: string } | null; failed: boolean }> {
  const out = await runGitAsync(
    repo,
    ['log', '-g', '-1', '--format=%H%x09%gs', '--end-of-options', ref],
    { timeout },
  );
  if (out.killed || out.code !== 0) {
    return { entry: null, failed: true };
  }
  const [oid, message] = out.stdout.trim().split('\t');
  return { entry: oid ? { oid, message: message ?? '' } : null, failed: false };
}
