/*
 * The default branch of a repo: the one place that knows the usual names and the order to try them. Pure: callers pass how to
 * tell whether a name exists in their repo (a local ref, a remote ref, a worktree lookup).
 */

/** The names a default branch usually has, in the order to try them when the repo does not say. */
export const USUAL_DEFAULT_BRANCHES = ['main', 'master'] as const;

/** Branches that are not a unit of work of their own: the usual default names and the other long-lived trunks. */
export const NON_WORK_BRANCHES: ReadonlySet<string> = new Set([
  ...USUAL_DEFAULT_BRANCHES,
  'develop',
  'development',
  'trunk',
]);

/** The names to try for a default branch: the repo's own answer first (when it gave one), then the usual names. */
export function defaultBranchCandidates(named?: string | null): string[] {
  return [...new Set([named, ...USUAL_DEFAULT_BRANCHES].filter((name): name is string => !!name))];
}

/** The first candidate the repo has (`exists`), or null when it has none. */
export function resolveDefaultBranch(
  named: string | null | undefined,
  exists: (name: string) => boolean,
): string | null {
  return defaultBranchCandidates(named).find(exists) ?? null;
}
