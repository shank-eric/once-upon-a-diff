/** What git says about one worktree. */

/** What git says about one worktree. */
export interface WorktreeFacts {
  path: string;
  main: string;
  /** the branch the main checkout is on, null when detached */
  mainBranch: string | null;
  repo: string | null;
  branch: string | null;
  head: string | null;
  detached: boolean;
  locked: boolean;
  lastCommitMs: number | null;
  /** when the folder was made (ms), null when unknown */
  created: number | null;
  /** the branch has never moved from where it was created (its reflog has one entry) */
  unmoved: boolean;
  modified: number | null;
  untracked: number | null;
  statusHead: string | null;
  statusAt: number | null;
  unpushed: number | null;
  sizeKb: number | null;
  sizeAt: number | null;
  /** the repo's default branch: origin/HEAD's, else init.defaultBranch, else main or master */
  defaultBranch: string | null;
  /** the tip is an ancestor of the default branch, or of the main checkout's own branch when that is built on it (null: could not tell) */
  merged: boolean | null;
  /**
   * not merged, but each commit has a copy there: the same patch, by `git cherry` (null: could not tell).
   */
  superseded: boolean | null;
  /** a branch whose tip is also origin's branch of the same name (a review checkout: nothing local) */
  onRemote: boolean;
  /** a detached HEAD that some branch (local or remote) reaches; true for a branch */
  reachable: boolean | null;
  /** ignored files that cannot be rebuilt (.env, *.local.json, ...), from the last status */
  ignored: string[];
  /** the real story folders in its .once-upon/ (Clean up moves them to the once-upon home), from the last status */
  stories?: string[];
  /** a removal failed or timed out: it needs a look, and Clean up is not offered again */
  attention?: string;
  /** read from worktrees.json and not yet confirmed by a scan in this process */
  loaded?: boolean;
}
