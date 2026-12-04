/*
 * What the code host (GitHub today) answers, in our own words: the types of the domain calls in github/, with none of
 * the host's field names or enums in them. Types only, no import of the gh code, so state and core import this by name
 * and github/ stays the one folder only foundation/gh.ts imports. `CodeHost` is the set of calls a host offers: a second
 * host would be another implementation of it, picked per repo.
 */

/** What changed in one file between two commits. */
export interface ChangedFile {
  path: string;
  /** where a renamed file was before */
  previousPath?: string;
  change: 'created' | 'deleted' | 'renamed' | 'modified';
  /** the unified diff's hunks, when the host gives them (not for a binary or a very large file) */
  patch?: string;
}

/** Two commits compared: how the second stands against the first, how far ahead it is, and the files between. */
export interface Comparison {
  status: 'ahead' | 'behind' | 'diverged' | 'identical' | 'unknown';
  /** the commits the second has that the first lacks, null when the host did not say */
  ahead: number | null;
  files: ChangedFile[];
}

/** One of the reviewer's comments on a PR. */
export interface GithubComment {
  state: 'posted' | 'pending';
  path: string | null;
  line: number;
  body: string;
  url: string | null;
}

/** A PR in a list of the open PRs that wait on you or are yours. `created_at` is there when the host gave one. */
export interface RequestedPr {
  repo: string;
  number: number;
  created_at?: string;
}

/** An account on a PR: its login, and whether it is a tool (a bot account). */
export interface Person {
  login: string;
  bot: boolean;
}

/** A comment or a review body on a PR: when it was written (or a review submitted), its text, who wrote it. */
export interface Remark {
  at?: string;
  body?: string;
  author: Person | null;
}

/** What stands between a PR and its merge button, by the host's account of it; `unknown` while it is worked out. */
export type MergeState =
  'clean' | 'has_hooks' | 'unstable' | 'draft' | 'dirty' | 'behind' | 'blocked' | 'unknown';

/** A review's verdict; `other` is a dismissed or pending review, or one the host gives no verdict for. */
export type Verdict = 'approved' | 'changes_requested' | 'commented' | 'other';

/**
 * A PR as the gather step stored it (pr.json): the facts the story brief and publish read. The host's words are ours
 * here, lowercased and not collapsed (`decision`, `mergeState` and a review's `verdict` keep every value the host gave,
 * so a caller can print them back as it got them); a field the file lacks is absent.
 */
export interface StoredPr {
  number?: number;
  url?: string;
  /** `owner/name`, from the url ('' when there is none) */
  repo: string;
  title?: string;
  /** the author's login */
  author?: string;
  baseBranch?: string;
  headBranch?: string;
  baseOid?: string;
  headOid?: string;
  state?: string | null;
  draft?: boolean;
  decision?: string | null;
  mergeState?: string | null;
  createdAt?: string;
  updatedAt?: string;
  mergedAt?: string | null;
  body?: string;
  /** who is asked to review: a login, else a name, else a team slug */
  requested: (string | undefined)[];
  commits: { oid: string; at: string; subject: string; body: string }[];
  reviews: { author?: string; verdict?: string | null; at: string; body: string }[];
}

/** What the host says about one PR (first page of its files aside): the facts the board shows and the reviewed check reads. */
export interface PullSnapshot {
  number: number | null;
  url: string | null;
  title: string | null;
  author: Person | null;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  headBranch: string | null;
  /** false once the head branch is deleted (for a fork PR, the fork's) */
  headBranchExists: boolean;
  baseBranch: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  mergeState: MergeState;
  /** the host's overall review verdict when it is approved or still required, else null */
  decision: 'approved' | 'review_required' | null;
  /** the approvals the base branch's protection demands (the strictest of its rules), null when none do */
  requiredByProtection: number | null;
  /** logins of the people asked to review */
  requestedReviewers: string[];
  /** each reviewer's latest review that gives a verdict */
  standingReviews: { verdict: Verdict; author: Person | null }[];
  reviews: { verdict: Verdict; body?: string; at?: string; author: Person | null }[];
  threads: { resolved: boolean; opener?: Remark; comments: Remark[] }[];
  /** comments on the conversation, not on the diff */
  comments: Remark[];
  lastCommit?: {
    at: string;
    authorLogin: string | null;
    checks: 'success' | 'failure' | 'pending' | null;
  };
}

/** One page of a PR's check: who is asking, the PR as it stands, and how its files are marked on this page. */
export interface PullPage {
  viewer: string;
  pull: PullSnapshot;
  files: { total: number; viewed: number; next: string | null };
}

/** The PRs a branch has, own repo only (a fork's branch of the same name is someone else's work). */
export interface BranchPulls {
  /** the PR's head commit comes with it, as it is asked for anyway */
  open: { number: number; headSha: string }[];
  /** newest merge first; `commitShas` are the PR's last commits */
  merged: { number: number; mergedAt: string | null; headSha: string; commitShas: string[] }[];
}

/** The PRs a branch has that may have landed a card, own repo only, with the repo's default branch. */
export interface LandingPulls {
  defaultBranch: string | null;
  pulls: {
    number: number;
    mergedAt: string | null;
    closedAt: string | null;
    base: string;
    mergeSha: string | null;
  }[];
}

/** A comment to put into the reviewer's pending review. `side` is the diff side: L the old file, R the new. */
export interface PendingComment {
  path: string;
  line: number;
  side: 'L' | 'R';
  body: string;
}

/** The calls the code host answers, each in our own types. Every call rejects with the first line of what the host said. */
export interface CodeHost {
  /** the signed-in account's login, null when the host does not say */
  viewer(): Promise<string | null>;
  /** the commit a PR's head is at */
  prHeadSha(repo: string, number: number): Promise<string>;
  /** a PR's head branch, one short call, null when the host gives none */
  prHeadBranch(repo: string, number: number): Promise<string | null>;
  compare(repo: string, from: string, to: string): Promise<Comparison>;
  /** the account's own comments on a PR: posted, and in its pending review */
  reviewerComments(repo: string, number: number, login: string | null): Promise<GithubComment[]>;
  /** the approvals the base branch's rulesets require, null when none do */
  requiredApprovals(repo: string, base: string): Promise<number | null>;
  /** a PR as it stands, with the files from this cursor on (the first page when none) */
  pullPage(repo: string, number: number, after?: string): Promise<PullPage>;
  /** the open PRs waiting on your review and the ones you opened */
  requestedPulls(): Promise<RequestedPr[]>;
  pullsOfBranch(repo: string, branch: string): Promise<BranchPulls>;
  landingPulls(repo: string, branch: string): Promise<LandingPulls>;
  /** the open PRs whose head is this branch of the repo itself */
  openPulls(
    repo: string,
    branch: string,
  ): Promise<{ number: number; url: string; createdAt?: string }[]>;
  /** adds a comment to the account's pending review, starting one when it has none; null when there is no such PR */
  addPendingReviewComment(
    repo: string,
    number: number,
    comment: PendingComment,
  ): Promise<{ review: string; started: boolean; url: string | null } | null>;
}

/** A merged PR: its number, the commit it made on the base branch (the merge, the squash or the last rebased commit), when it merged and into what. */
export interface MergedPr {
  number: number;
  merge_oid: string;
  merged_at: string;
  base: string;
}
/** A PR closed without merging: its number and when GitHub closed it (a merged PR is never one of these: `merged_at` is absent). */
export interface ClosedPr {
  number: number;
  closed_at: string;
  merged_at?: undefined;
}
/** The merged PR a branch has (else its newest PR closed unmerged), or null. Rejects when GitHub can't be asked. */
export type MergedCheck = (repo: string, branch: string) => Promise<MergedPr | ClosedPr | null>;

/** The PR GitHub has for a branch: an open one, else the latest merged one that the local branch contains. */
export interface BranchPr {
  number: number;
  state: 'open' | 'merged';
  merged_at: string | null;
  /** the PR's last commit on the branch: for a merged one, what a squash merge shipped, which no ancestor check can see */
  head_oid?: string;
  /**
   * The asked heads (a story's head, its approved head) that the merged PR contains. GitHub can add a commit after
   * approval (Update branch, an applied suggestion), so a squash merge's last commit is then none of the story's heads
   * while the approved one is still among the PR's commits.
   */
  shipped?: string[];
}
/**
 * `checkout` is the local checkout the branch is in, where a merged PR's head commit is looked for. `heads` are commits
 * the caller's stories are at (the head, the approved head): a merged PR whose last commit is one of them counts without
 * the local branch containing it, which a deleted branch (`gh pr merge --delete-branch`) can't.
 */
export type BranchCheck = (
  repo: string,
  branch: string,
  checkout: string,
  heads?: string[],
) => Promise<BranchPr | null>;
