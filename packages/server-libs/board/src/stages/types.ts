/** What the build stages pass between them, and what they need from the Board that holds the caches. */
import type { RepoSettings, readSettings } from '@once-upon-a-diff/foundation/settings';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type {
  BoardCard,
  BoardSession,
  InboxLocalStory,
  InboxStory,
} from '@once-upon-a-diff/contracts/types';
import type { BuildFacts } from '../facts.ts';

/** The board's settings (config.json's board_* keys, read once per build). */
type BoardSettings = ReturnType<typeof readSettings>['board'];

/** A unit of work being assembled: a PR (with or without its story) or a branch that has no PR yet. */
export interface Work {
  key: string;
  repo: string | null;
  number: number | null;
  branch: string | null;
  story: InboxStory | null;
  /** a local story of the branch, for a branch with no PR story: the card's story then */
  local: InboxLocalStory | null;
  mergedAt: string | null;
  /** the id of the story built for a merged PR: its Done card links to it, and it takes no part in the column */
  mergedStory?: string;
  /** the card that story recorded (`meta.card`): a merged work keeps it */
  mergedCard?: string;
  title: string | null;
  /** a story was built for this PR (even one whose PR has since merged) */
  built: boolean;
  sessions: SessionView[];
  /** the branch the stored card of this PR holds: the head when GitHub has not answered for it (works.ts `branchOfWork`) */
  recordedBranch?: string | null;
  /**
   * The stored card this work is on (ADR-29), found by its PR number, else its story, session or attach (works.ts `assignCards`);
   * every later join of the card to this work goes by the id, so a head renamed since the card was stored still joins
   */
  card?: string;
}

/** A live session with what the board worked out about it. */
export interface SessionView {
  card: BoardSession;
}

/** What the board reads of a built story, a PR story's or a local one's. */
export type StoryFacts = Pick<InboxStory, 'id' | 'built_at' | 'reviewed_at' | 'reviewed_by'>;

/** The voice session as the board found it among the live sessions. */
export interface PinnedVoice {
  view: BoardSession;
  lane: string;
  repo: string | null;
  busy: boolean;
}

/**
 * What only the Board can answer, because it holds the caches (a few seconds each) and the background looks. The stages
 * call these and never touch the caches themselves.
 */
export interface Lookups extends GitReads, SyncLooks {}

/** The git reads (a branch, a repo, the worktrees, a landing): the Board's kept answers (facts.ts `GitFacts`), as a build reads them. */
export interface GitReads {
  /** a checkout's current branch (null when detached or not a repo) */
  branchOf(cwd: string, now: number): Promise<string | null>;
  /** the GitHub repo of a session's folder, waiting for the lookup only a moment */
  repoOf(cwd: string): Promise<string | null>;
  /** whether `repoOf` last answered for the folder in time (false: it went on with the last known repo) */
  repoAnswered(cwd: string): boolean;
  /** the worktrees of a checkout's repo, none when it isn't a repo */
  worktreesOf(cwd: string, now: number): Promise<Worktree[]>;
  /** whether a branch's work is in the repo's main line with no PR to say so */
  mergedLocally(
    trees: Worktree[],
    branch: string,
    now: number,
  ): Promise<{ at: number | null } | null>;
}

/** The kept git answers a build reads without waiting; a build reads a copy (facts.ts `LookFacts`) and the Board starts the look afterwards. */
export interface SyncLooks {
  /**
   * Where a story's ref (in its checkout) was last seen, null until the background look answers or when git cannot say.
   * It never runs git for the caller: an approval is held against the tip, and a null leaves it standing.
   */
  tipOf(repo: string, ref: string): string | null;
  /**
   * a PR card's commits ahead of origin, as the checkout of a local story of its branch has them (or, with no story, the
   * worktree on the branch, whose scanner `count` stands until the look at origin answers)
   */
  aheadFor(
    found: { story: string | null; checkout: string; count?: number },
    branch: string,
  ): BoardCard['ahead'];
  /**
   * Whether the branch's tip `tip`, in the worktree `checkout`, has moved past `told`, the commit a story or an author's work
   * was reviewed at: a new commit on top, or an amend (not a pure rebase). Null until the background look answers, or when git
   * cannot say; a null changes nothing on the card.
   */
  movedPast(
    checkout: string,
    told: string,
    tip: string,
    defaultBranch: string | null,
  ): boolean | null;
}

/** What every stage may read: the clock, the settings, the stores and the GitHub watcher. */
export interface BuildContext {
  home: string;
  now: Date;
  nowMs: number;
  settings: BoardSettings;
  /** config.json's per-repo settings (`repos`), by lower-cased key: read with `repoSettings` */
  repos: Record<string, RepoSettings>;
  /** the main-thread state the build reads, copied (facts.ts); its kicks are applied after the build */
  facts: BuildFacts;
  builds: Builds;
}
