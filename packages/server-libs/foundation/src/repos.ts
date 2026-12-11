/**
 * Which GitHub repo a story, a checkout or a listener is about, and where the
 * bridge has seen a checkout of each repo. Listeners are scoped per repo
 * (`once-upon wait --repo owner/name`), and the listen prompt
 * says which checkout to work from.
 *
 *   <home>/checkouts.json   {"owner/name": "/path/to/checkout"}, lowercased keys
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_RE } from '@once-upon-a-diff/terms/patterns';
import { canonicalRepo, repoKey, repoProblem, sameRepo } from '@once-upon-a-diff/terms/ids';
import { readSettings } from './settings.ts';
import {
  runGitAsync,
  originUrlFromConfig,
  remoteUrl,
  topLevel,
  branchName,
} from '@once-upon-a-diff/adapters/git';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { baseName } from '@once-upon-a-diff/terms/text';

export { REPO_RE, sameRepo };

const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
/** github.com and its subdomains (`ssh.github.com`, an ssh alias like `work.github.com`), never `github.example.com`. */
const isGitHubHost = (host: string): boolean =>
  host === 'github.com' || host.endsWith('.github.com');
const isAzureHost = (host: string): boolean =>
  host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com');

export interface Remote {
  /** Lowercased, with no user or port. */
  host: string;
  /** Everything before the last path segment: `group/sub` or Azure DevOps `org/project` stay whole. */
  owner: string;
  name: string;
}

/**
 * Where a remote URL points, on any host: https (user:token@, port), `ssh://` (user, port) or scp-style
 * `git@host:path`. Azure DevOps' `_git` (https) and `v3` (ssh) markers are dropped, so both forms of one repo agree.
 * Local paths and `file:` URLs give null. This does not say the host is GitHub: `repoOfRemote` does, and every caller
 * that reaches `gh` or builds a github.com URL goes through that.
 */
export function parseRemote(url: string | null | undefined): Remote | null {
  const text = String(url || '').trim();
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(text);
  let authority: string;
  let repoPath: string;
  let scpForm = false;
  if (scheme) {
    if (scheme[1].toLowerCase() === 'file') {
      return null;
    }
    authority = scheme[2];
    repoPath = scheme[3] || '';
  } else {
    const scp = /^([^/:\s]+):(?!\/\/)(.*)$/.exec(text);
    if (!scp) {
      return null;
    }
    authority = scp[1];
    repoPath = scp[2];
    scpForm = true;
  }
  const host = authority.replace(/^.*@/, '').replace(/:\d*$/, '').toLowerCase();
  // two characters at least: a drive letter (`C:/x/y`) is not a scp host
  // an underscore only appears in an ssh-config alias (`git@github_work:o/n`), which is never GitHub
  if (host.length < 2 || !(scpForm ? /^[a-z0-9._-]+$/ : /^[a-z0-9.-]+$/).test(host)) {
    return null;
  }
  const parts = repoPath
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean);
  if (host.endsWith('dev.azure.com') && parts[0] === 'v3') {
    parts.shift();
  }
  const marker = parts.indexOf('_git');
  if (marker >= 0 && isAzureHost(host)) {
    parts.splice(marker, 1);
  }
  if (parts.length < 2 || !parts.every((part) => SEGMENT_RE.test(part))) {
    return null;
  }
  return { host, owner: parts.slice(0, -1).join('/'), name: parts[parts.length - 1] };
}

/**
 * owner/name from a GitHub remote URL (https or ssh), else null: a GitHub Enterprise, GitLab or Azure DevOps origin is
 * null here on purpose. The result goes to `gh`, to github.com URLs and into repo keys that become them.
 */
export function repoOfRemote(url: string | null | undefined): string | null {
  const remote = parseRemote(url);
  return remote && isGitHubHost(remote.host) && !remote.owner.includes('/')
    ? `${remote.owner}/${remote.name}`
    : null;
}

/**
 * Whether a remote URL, on any host, is the repo `repo` (owner/name) names. The last owner segment counts as the owner
 * (`Platform/dashifi` for Azure DevOps), so `acme/widgets` also accepts `group/acme/widgets`. That looseness is
 * deliberate: this only guards a local `git rev-parse` in a checkout the agent was started in, and never reaches gh.
 */
export function remoteNamed(
  url: string | null | undefined,
  repo: string | null | undefined,
): boolean {
  const remote = parseRemote(url);
  if (!remote || !repo) {
    return false;
  }
  const owners = [remote.owner, baseName(remote.owner)];
  return owners.some((owner) => sameRepo(`${owner}/${remote.name}`, repo));
}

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

/**
 * What `repoOfCheckout` finds for a checkout without a git process: its answer if it has one, else its origin read from
 * the git config file when that is a sure answer (see `originUrlFromConfig`), else null with a look off the loop
 * (`repoOfCheckoutAsync`) that fills the answer for later calls. Only a found repo, or the config's sure answer, is kept
 * for good: a failed or timed-out look is never kept here (the async look keeps it for its TTL), and a folder that is
 * missing is remembered as such for a few minutes. For a board build, which must not spawn git on the loop.
 */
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

/**
 * Fills the per-process answer of `repoOfCheckout` for these checkouts without blocking: run once at start, so the first
 * board build after a restart does not spend a `git remote get-url` per checkout on the loop (the build stands still for
 * it, about 1.5 s for a hundred stories). A checkout already answered, or whose look fails, is left to `repoOfCheckout`.
 */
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

/**
 * Like `repoOfCheckout`, without blocking the process: git runs with a timeout and no shell, and the answer (a failure
 * too) is kept per checkout for `ttlMs`, so a fixed remote is picked up later. Callers asking while a look is running
 * share it. `run` and `now` are for tests.
 */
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
  if (kept && now() - kept.at < ttlMs && now() >= kept.at) {
    return Promise.resolve(kept.repo);
  }
  const running = lookups.get(dir);
  if (running) {
    return running;
  }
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

const file = (home: string) => path.join(home, 'checkouts.json');
const readAll = (home: string) => readJson<Record<string, string>>(file(home), {}) || {};

/** Note where a repo's checkout is (from a local story, or a listener's working folder). */
export function seenCheckout(
  home: string,
  repo: string | null | undefined,
  dir: string | null | undefined,
): void {
  if (!repo || !dir || !REPO_RE.test(repo)) {
    return;
  }
  const all = readAll(home);
  const key = repoKey(repo);
  if (all[key] === dir) {
    return;
  }
  all[key] = dir;
  try {
    ensureDir(home);
    writeJsonAtomic(file(home), all);
  } catch {
    /* a convenience */
  }
}

/** The checkout recorded for a repo (checkouts.json, keyed by the repo), or null; the folder may be gone. */
export const recordedCheckout = (home: string, repo: string): string | null =>
  readAll(home)[repoKey(repo)] ?? null;

/** The repos the bridge has recorded a checkout of (the keys of checkouts.json, lowercase), whether or not the folder is still there. */
export const seenCheckoutRepos = (home: string): string[] => Object.keys(readAll(home));

/**
 * The repos this machine already works in: the checkouts the bridge has seen, the repos of the PRs it has built (builds.json),
 * the checkout's own origin when given, and any repo that two or more backlog cards (`cardRepos`, one entry a card) are on.
 * A repo on one card alone is not known by that card: a typo would pass itself.
 */
function knownRepos(
  home: string,
  { cardRepos = [], origin = null }: { cardRepos?: (string | null)[]; origin?: string | null } = {},
): string[] {
  const built = Object.values(
    readJson<Record<string, { repo?: unknown } | null>>(path.join(home, 'builds.json'), {}) || {},
  ).map((build) => build?.repo);
  const onCards = new Map<string, { repo: string; cards: number }>();
  for (const repo of cardRepos) {
    if (repo) {
      const seen = onCards.get(repoKey(repo)) ?? { repo: canonicalRepo(repo), cards: 0 };
      seen.cards++;
      onCards.set(repoKey(repo), seen);
    }
  }
  return [
    ...seenCheckoutRepos(home),
    ...built,
    origin,
    ...[...onCards.values()].filter((seen) => seen.cards >= 2).map((seen) => seen.repo),
  ].filter((repo): repo is string => typeof repo === 'string' && !!repo);
}

/**
 * The spelling of a typed repo this machine already uses, so a card's repo has one casing (GitHub's names compare without
 * case, but the board's lanes and menus show what the card says). The checkout's origin wins; else the typed spelling when a card already has it
 * exactly; else the most used spelling on the cards (the first met when tied); else the repo as typed. Only a spelling that differs in case counts: a named typo is
 * not rewritten here (`typedRepoNote` asks about it). Never asks the network.
 */
export function canonicalCasing(
  typed: string | null | undefined,
  spellings: { origin?: string | null; cardRepos?: (string | null | undefined)[] } = {},
): string | null {
  const repo = (typed ?? '').trim();
  if (!repo) {
    return typed ?? null;
  }
  const lower = repo.toLowerCase();
  if (spellings.origin && spellings.origin.toLowerCase() === lower) {
    return spellings.origin;
  }
  if ((spellings.cardRepos ?? []).includes(repo)) {
    return repo;
  }
  const counts = new Map<string, number>();
  for (const one of spellings.cardRepos ?? []) {
    if (one && one.toLowerCase() === lower) {
      counts.set(one, (counts.get(one) ?? 0) + 1);
    }
  }
  const [best] = [...counts.entries()].sort((first, second) => second[1] - first[1])[0] ?? [repo];
  return best;
}

/**
 * What to warn about a repo someone typed (a flag or a form), or null when it is on a known repo or nothing was typed. Only a
 * typed repo is asked about: one taken from a checkout's origin is the checkout's. Warns now; the flip (ADR-25) refuses.
 */
export function typedRepoNote(
  home: string,
  typed: string | null | undefined,
  known: { cardRepos?: (string | null)[]; origin?: string | null } = {},
): string | null {
  return typed ? repoProblem(typed, knownRepos(home, known)) : null;
}

/** Every checkout folder the bridge has recorded, whatever its repo, that still exists. */
export function seenCheckouts(home: string): string[] {
  return Object.values(readAll(home)).filter((dir) => typeof dir === 'string' && existsSync(dir));
}

/**
 * Where to work on a repo: the checkout the bridge has seen, else <dir>/<name> for each of config.json's
 * checkout_dirs (default ~/Development) when its origin is that repo, else null. ONCE_UPON_DEV_DIR overrides them.
 * dev: a checkout folder to look in instead.
 */
export function checkoutFor(
  home: string,
  repo: string | null | undefined,
  { dev }: { dev?: string } = {},
): string | null {
  if (!repo) {
    return null;
  }
  const seen = readAll(home)[repoKey(repo)];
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
