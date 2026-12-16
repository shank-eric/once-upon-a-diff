import { spawnSync } from 'node:child_process';

/** `git` run to completion with its exit code, or null when it was killed or did not start. */
function gitCode(repo: string, args: string[]): { code: number; stdout: string } | null {
  const done = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20000 });
  return done.status === null ? null : { code: done.status, stdout: done.stdout };
}

/** Whether `ancestor` is behind `descendant` as git answers it (exit 0 or 1); null for any other failure. */
function ancestryOf(repo: string, ancestor: string, descendant: string): boolean | null {
  const done = gitCode(repo, [
    'merge-base',
    '--is-ancestor',
    '--end-of-options',
    ancestor,
    descendant,
  ]);
  return done && done.code <= 1 ? done.code === 0 : null;
}

/** `tip` is `approved` plus only merges of the default branch: `plain`; anything else `not`; git trouble `unknown`. */
export type MergeChain = 'plain' | 'not' | 'unknown';

/**
 * Every commit from `approved` to `tip` along first parents must be a two-parent merge whose second parent is in one of
 * `bases` (the default branch, local or origin's) and whose tree is exactly what `git merge-tree --write-tree` gives for its
 * parents with no conflict. An octopus merge, a conflict, a git without `--write-tree` or a commit of its own is `not`.
 */
export function mergeChainOf(
  repo: string,
  approved: string,
  tip: string,
  bases: string[],
): MergeChain {
  const listed = gitCode(repo, ['rev-list', '--first-parent', '--parents', `${approved}..${tip}`]);
  if (!listed || listed.code !== 0) {
    return 'unknown';
  }
  const rows = listed.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '));
  if (!rows.length) {
    return 'not';
  }
  let seen: MergeChain = 'plain';
  for (const [index, [commit, ...parents]] of rows.entries()) {
    const below = index + 1 < rows.length ? rows[index + 1][0] : approved;
    if (parents.length !== 2 || parents[0] !== below) {
      return 'not';
    }
    const one = plainMergeOf(repo, commit, parents as [string, string], bases);
    if (one === 'not') {
      return 'not';
    }
    if (one === 'unknown') {
      seen = 'unknown';
    }
  }
  return seen;
}

function plainMergeOf(
  repo: string,
  commit: string,
  parents: [string, string],
  bases: string[],
): MergeChain {
  const inBase = bases.map((base) => ancestryOf(repo, parents[1], base));
  if (!inBase.includes(true)) {
    return inBase.includes(null) ? 'unknown' : 'not';
  }
  return mergedTreeMatches(repo, commit, parents);
}

/** Whether `commit`'s tree is exactly what a clean `git merge-tree --write-tree` of its parents gives (a conflict is `not`, as is a git too old for the option). */
function mergedTreeMatches(repo: string, commit: string, parents: [string, string]): MergeChain {
  const merged = gitCode(repo, [
    'merge-tree',
    '--write-tree',
    '--no-messages',
    '--end-of-options',
    ...parents,
  ]);
  if (!merged || (merged.code !== 0 && merged.code !== 1 && merged.code !== 129)) {
    return 'unknown';
  }
  if (merged.code !== 0) {
    return 'not';
  }
  const own = gitCode(repo, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${commit}^{tree}`,
  ]);
  if (!own || own.code !== 0) {
    return 'unknown';
  }
  return merged.stdout.split('\n')[0].trim() === own.stdout.trim() ? 'plain' : 'not';
}
