import { existsSync } from 'node:fs';
import path from 'node:path';
import { REPO_RE } from '@once-upon-a-diff/terms/patterns';
import { canonicalRepo, repoKey, repoProblem } from '@once-upon-a-diff/terms/ids';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';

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

/** a repo on two or more backlog cards counts (one card alone would let a typo pass itself) */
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

export function canonicalCasing(
  typed: string | null | undefined,
  spellings: { origin?: string | null; cardRepos?: (string | null | undefined)[] } = {},
): string | null {
  const repo = (typed ?? '').trim();
  if (!repo) {
    return typed ?? null;
  }
  if (spellings.origin && spellings.origin.toLowerCase() === repo.toLowerCase()) {
    return spellings.origin;
  }
  const cardRepos = spellings.cardRepos ?? [];
  return cardRepos.includes(repo) ? repo : mostUsedSpelling(repo, cardRepos);
}

function mostUsedSpelling(repo: string, cardRepos: (string | null | undefined)[]): string {
  const lower = repo.toLowerCase();
  const counts = new Map<string, number>();
  for (const one of cardRepos) {
    if (one && one.toLowerCase() === lower) {
      counts.set(one, (counts.get(one) ?? 0) + 1);
    }
  }
  const [best] = [...counts.entries()].sort((first, second) => second[1] - first[1])[0] ?? [repo];
  return best;
}

/** A repo from a checkout's origin is never asked about. A warning only, and it stays one (ADR-25). */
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
