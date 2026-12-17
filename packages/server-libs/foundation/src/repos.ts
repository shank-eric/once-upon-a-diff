import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_RE } from '@once-upon-a-diff/terms/patterns';
import { sameRepo } from '@once-upon-a-diff/terms/ids';
import { readSettings } from './settings.ts';
import { recordedCheckout } from './checkouts.ts';
import { repoOfRemote } from './remote.ts';
import {
  runGitAsync,
  originUrlFromConfig,
  remoteUrl,
  topLevel,
  branchName,
} from '@once-upon-a-diff/adapters/git';

export { REPO_RE, sameRepo };
export { parseRemote, repoOfRemote, remoteNamed, type Remote } from './remote.ts';
export {
  seenCheckout,
  recordedCheckout,
  seenCheckoutRepos,
  seenCheckouts,
  canonicalCasing,
  typedRepoNote,
} from './checkouts.ts';

const byDir = new Map<string, string | null>();
/** The GitHub repo a checkout's origin points at, or null. Cached per process. */
export function repoOfCheckout(dir: string | null | undefined): string | null {
  if (!dir) {
    return null;
  }
  if (byDir.has(dir)) {
    return byDir.get(dir) as string | null;
  }
  let repo: string | null = null;
  try {
    repo = repoOfRemote(remoteUrl(dir));
  } catch {
    repo = null;
  }
  byDir.set(dir, repo);
  return repo;
}

/** Folders found missing, and when: asked again after `MISSING_RECHECK_MS`, since a checkout may be cloned later. */
const missingAt = new Map<string, number>();
const MISSING_RECHECK_MS = 5 * 60 * 1000;

/** A failed look is not kept; a missing folder is remembered for a few minutes. */
export function repoOfCheckoutKnown(dir: string | null | undefined): string | null {
  if (!dir) {
    return null;
  }
  if (byDir.has(dir)) {
    return byDir.get(dir) as string | null;
  }
  const missed = missingAt.get(dir);
  if (missed !== undefined && Date.now() - missed < MISSING_RECHECK_MS) {
    return null;
  }
  if (!existsSync(dir)) {
    missingAt.set(dir, Date.now());
    return null;
  }
  missingAt.delete(dir);
  const url = originUrlFromConfig(dir);
  if (url) {
    const repo = repoOfRemote(url);
    byDir.set(dir, repo);
    return repo;
  }
  // best effort: a failure here only means the next build asks again once the async look's TTL is over
  void repoOfCheckoutAsync(dir).then((repo) => {
    if (repo && !byDir.has(dir)) {
      byDir.set(dir, repo);
    }
  });
  return lastKnownRepo(dir) ?? null;
}

/** How many checkouts `warmRepos` looks at at once. */
const WARM_AT_ONCE = 4;

/** so the first board build after a restart runs no `git remote get-url` per checkout (about 1.5 s per hundred stories) */
export async function warmRepos(dirs: (string | null | undefined)[]): Promise<void> {
  const todo = [...new Set(dirs)].filter((dir): dir is string => !!dir && !byDir.has(dir));
  const next = async (): Promise<void> => {
    for (let dir = todo.pop(); dir; dir = todo.pop()) {
      const out = await runGitAsync(dir, ['remote', 'get-url', 'origin'], {
        timeout: REPO_LOOKUP_TIMEOUT_MS,
      });
      if (out.code === 0 && !byDir.has(dir)) {
        byDir.set(dir, repoOfRemote(out.stdout));
      }
    }
  };
  await Promise.all(Array.from({ length: WARM_AT_ONCE }, next));
}

/** How long one `git remote get-url` may take before it counts as a failure (a hung mount must not hold anything up). */
const REPO_LOOKUP_TIMEOUT_MS = 3000;
/** How long an answer, or a failure, is kept before the next look. */
const REPO_LOOKUP_TTL_MS = 5 * 60 * 1000;

const asyncByDir = new Map<string, { at: number; repo: string | null }>();
const lookups = new Map<string, Promise<string | null>>();

/** What the last look at a checkout found, even one past its expiry: undefined when it was never looked at. */
export const lastKnownRepo = (dir: string | null | undefined): string | null | undefined =>
  dir ? asyncByDir.get(dir)?.repo : null;

export function repoOfCheckoutAsync(
  dir: string | null | undefined,
  {
    ttlMs = REPO_LOOKUP_TTL_MS,
    timeoutMs = REPO_LOOKUP_TIMEOUT_MS,
    now = Date.now,
    run = runGitAsync,
  }: {
    ttlMs?: number;
    timeoutMs?: number;
    now?: () => number;
    run?: typeof runGitAsync;
  } = {},
): Promise<string | null> {
  if (!dir) {
    return Promise.resolve(null);
  }
  const kept = asyncByDir.get(dir);
  if (kept && isFresh(kept.at, now, ttlMs)) {
    return Promise.resolve(kept.repo);
  }
  return lookups.get(dir) ?? startLookup(dir, { timeoutMs, now, run });
}

const isFresh = (keptAt: number, now: () => number, ttlMs: number): boolean =>
  now() - keptAt < ttlMs && now() >= keptAt;

function startLookup(
  dir: string,
  { timeoutMs, now, run }: { timeoutMs: number; now: () => number; run: typeof runGitAsync },
): Promise<string | null> {
  const lookup = run(dir, ['remote', 'get-url', 'origin'], { timeout: timeoutMs })
    .then((out) => (out.code === 0 ? repoOfRemote(out.stdout) : null))
    .catch(() => null)
    .then((repo) => {
      asyncByDir.set(dir, { at: now(), repo });
      lookups.delete(dir);
      return repo;
    });
  lookups.set(dir, lookup);
  return lookup;
}

/** Forget what was kept about checkouts, for tests. */
export function forgetRepoLookups(): void {
  asyncByDir.clear();
  lookups.clear();
}

export function checkoutFor(
  home: string,
  repo: string | null | undefined,
  { dev }: { dev?: string } = {},
): string | null {
  if (!repo) {
    return null;
  }
  const seen = recordedCheckout(home, repo);
  if (seen && existsSync(seen)) {
    return seen;
  }
  const name = repo.split('/')[1];
  const dirs = dev ? [dev] : readSettings(home).checkoutDirs;
  for (const dir of dirs.map((base) => path.join(base, name))) {
    if (existsSync(dir) && sameRepo(repoOfCheckout(dir), repo)) {
      return dir;
    }
  }
  return null;
}

/** ~ for the home folder, so the prompt reads well. */
export const tilde = (dir: string): string =>
  dir && dir.startsWith(os.homedir() + path.sep) ? `~${dir.slice(os.homedir().length)}` : dir;

/** The top folder of the checkout `dir` is in. Throws outside a checkout. */
export const checkoutRoot = (dir: string): string => topLevel(dir);

/** The branch checked out in `dir`, or null when HEAD is detached or it is not a checkout. */
export const currentBranch = (dir: string): string | null => branchName(dir);
