import type { BoardAgent, BoardBeat } from './agent-types.ts';

/** A branch tip no run accounts for: the worktree's checkout, and the commit at its head. */
export interface BoardOutside {
  sha: string;
  branch: string;
  repo: string;
  /** the worktree the tip is in */
  path: string;
}

/** What git and GitHub say about one worktree (board/src/worktrees/worktrees.ts). */
export interface BoardWorktree {
  path: string;
  /** the folder's name */
  name: string;
  /** owner/name when the origin is on GitHub */
  repo: string | null;
  /** the lane it belongs to, as a lane key: the repo's owner/name, else the main checkout's folder */
  lane: string;
  /** the lane's label as the board shows it, set on the Worktrees lane's items: the short name, unless another lane shares it */
  lane_label?: string;
  /** the repo's main checkout */
  main: string;
  /** null when detached */
  branch: string | null;
  /** the newest commit's time at HEAD */
  last_commit_at: string | null;
  state: 'clean' | 'dirty' | 'unknown';
  modified: number | null;
  untracked: number | null;
  /** commits on no remote; null when unknown */
  unpushed: number | null;
  size_kb: number | null;
  /** the branch's PR as far as GitHub last said */
  pr: { number: number | null; state: 'open' | 'merged' | 'none' | 'unknown' };
  /**
   * merged: the tip is in the default branch (or in the main checkout's branch when that is built on it). superseded: not
   * there, but each commit has a copy (the same patch). pr_merged: its PR
   * merged. pushed: a review checkout, the same as origin's branch with nothing local. new: no commits of its own yet.
   */
  verdict: 'merged' | 'superseded' | 'pr_merged' | 'pushed' | 'unmerged' | 'new' | 'unknown';
  /** live sessions and open registered agents whose folder is in it: by id, `label` is only for showing */
  in_use: { kind: 'session' | 'agent'; id: string; label: string }[];
  locked: boolean;
  /** ignored files that cannot be rebuilt (.env, *.local.json, ...): removing the folder deletes them, so the confirm names them */
  ignored: string[];
  /** story folders in its .once-upon/ that Clean up moves to the once-upon home before it deletes the folder */
  stories: string[];
  /** a removal failed or timed out: it needs a look, and Clean up is not offered again */
  attention: string | null;
  /** the facts are from before this bridge's last start, or a scan has not confirmed them */
  stale: boolean;
  /** Clean up is offered: clean, not in use, and its work is in live or its PR merged */
  removable: boolean;
  /** why it is not removable */
  keep: string[];
  /** the cleanup also deletes the (merged) branch */
  deletes_branch: boolean;
}

/** What a started backlog item is being worked by (state/src/queues/backlog/backlog-links.ts). */
export interface BoardStartedLinks {
  worktrees: { path: string; name: string }[];
  sessions: { id: string; title: string }[];
  /** the registered agent whose run names the item, with its latest beat */
  agent: {
    name: string;
    state: BoardAgent['state'];
    beat: BoardBeat | null;
    outcome: string | null;
    /** when its finish event says it ended (null while it is open) */
    ended_at: string | null;
  } | null;
  /** the branch's work has merged */
  merged: boolean;
  /** when it merged, as far as the bridge can tell (a PR's merged time, or a fast-forwarded branch's tip commit); null when unknown */
  merged_at: string | null;
  /** something is linked and the work has not merged: the card stays past the day */
  active: boolean;
}

/** A session listening for requests, and which session that is. */
export interface BoardListening {
  consumer: string;
  /** the Claude Code session that runs the wait (found from the wait's parent processes), or null when it can't be told */
  session: string | null;
  title: string | null;
  can_focus: boolean;
}

/** A branch to review without a story: its name and the checkout it is in. */
export interface BoardReview {
  branch: string;
  path: string;
}

/** What Build story would type, and into which session: null session means every session on the card is busy. */
export interface BoardBuild {
  session: string | null;
  prompt: string;
  /** why the button is off: "session busy", or that no tab is known */
  blocked: string | null;
}
