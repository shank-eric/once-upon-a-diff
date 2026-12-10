import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import {
  ghBranchCheck,
  ghRequestedCheck,
  type BranchCheck,
  type BranchPr,
  type PrCheck,
  type PrFacts,
  isGone,
  type RequestedCheck,
  type RequestedPr,
} from '../github-checks.ts';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import {
  readGithubAnswers,
  writeGithubAnswers,
  type GithubAnswers,
} from '@once-upon-a-diff/adapters/stores/github-answers';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';

/** How long one PR's answer (including "nothing yet") is kept before asking GitHub again. */
const CACHE_MS = GITHUB_WINDOWS.watcherCache;
/** The longest wait between two asks about a PR or branch whose asks keep failing. */
const MAX_BACKOFF_MS = GITHUB_WINDOWS.watcherMaxBackoff;

/** What GitHub said about one PR, when it was asked, and the stories it has been applied to. */
export interface Check {
  at: number;
  facts: Promise<PrFacts | null>;
  applied: Set<string>;
  /** true until the ask has answered or failed: a queued ask counts as out, so no second one is made behind it */
  pending: boolean;
}

/** Starts a child process when the process-wide gate has room (the board's SpawnGate fits this; core cannot import it). */
export interface ForkGate {
  run<T>(start: () => Promise<T>): Promise<T>;
}

/** What a watcher takes beyond the story store and the PR check: its cache time, the GitHub lookups it may replace, and the gates its forks wait at. */
export interface WatcherOptions {
  cacheMs?: number;
  /** quick local git forks (rev-parse, the default-branch chain) */
  gate?: ForkGate;
  /** `gh` asks (the network): the board's slow gate, shared with `ls-remote` and `du`, so they never hold up the quick forks */
  slowGate?: ForkGate;
  checkBranch?: BranchCheck;
  checkRequested?: RequestedCheck;
  home?: string;
}

/** The three gh asks, each started through the slow gate when there is one: it holds a slot for its whole run, so a build's worth start a few at a time. */
function slowGated(
  slowGate: ForkGate | undefined,
  asks: { check: PrCheck; checkBranch: BranchCheck; checkRequested: RequestedCheck },
): typeof asks {
  if (!slowGate) {
    return asks;
  }
  const { check, checkBranch, checkRequested } = asks;
  return {
    check: (repo, number) => slowGate.run(() => check(repo, number)),
    checkBranch: (...args) => slowGate.run(() => checkBranch(...args)),
    checkRequested: () => slowGate.run(() => checkRequested()),
  };
}

export class WatcherState {
  /** One check per PR: when it was asked, what it found (null when GitHub couldn't say), and the stories it has been applied to. */
  protected checked = new Map<string, Check>();

  protected running = new Set<Promise<void>>();

  /** per PR: what GitHub last said and when that answer came (kept across a restart) */
  protected known = new Map<string, { at: number; info: PrInfo }>();

  /**
   * per PR or branch: how many asks in a row failed, when the last one did, and whether GitHub said the PR or repo does not
   * exist (never asked again until a ping names it). A success clears it.
   */
  protected failures = new Map<string, { n: number; gone: boolean }>();

  /** per branch: how many asks were made (only the newest one's answer is kept, an older ask finishing later is dropped) */
  protected branchSeq = new Map<string, number>();

  /** per branch: the newest ask whose answer landed (a failed newest ask leaves an older one's good answer in place) */
  protected branchAnswered = new Map<string, number>();

  /**
   * The branches whose answer was loaded from the file and not yet replaced by one from this run: shown on the board as
   * the last known state, but never a reason to write a permanent mark (kickLocal).
   */
  protected loadedBranches = new Set<string>();

  /** where the answers are kept (the bridge's home), or undefined for none */
  protected home: string | undefined;

  /** what is in the file: the last answer of each kind, by the time it came */
  protected kept: GithubAnswers = { branches: {}, prs: {}, requested: null };

  protected saveAt = 0;

  protected saving = false;

  protected branches = new Map<
    string,
    {
      /** when it was asked (the cache's clock, not the answer's age) */
      at: number;
      /** when the answer in `pr` came, undefined when GitHub hasn't answered */
      answeredAt?: number;
      pr: BranchPr | null | undefined;
      heads: string[];
      /** set while `pr` is an older ask's answer: the heads it covered, which `heads` shrinks to if the newest ask fails */
      prHeads?: string[];
      /** the newest ask failed, so an older ask finishing later answers only for its own heads */
      newestFailed?: boolean;
    }
  >();

  /** when each local story's head was last looked for in the default branch (story id and head commit) */
  protected delivered = new Map<string, number>();

  protected stories: StoryStore;

  protected check: PrCheck;

  protected checkBranch: BranchCheck;

  protected checkRequested: RequestedCheck;

  protected gate: ForkGate | undefined;

  /** Starts a local git fork through the gate when there is one. Only a fork whose own callees are not gated: a gate never waits on itself. */
  protected forked<T>(start: () => Promise<T>): Promise<T> {
    return this.gate ? this.gate.run(start) : start();
  }

  protected asked: { at: number; list: RequestedPr[] } | null = null;

  /** how many asks for the lists were made (only the newest one's answer is kept) */
  protected askedSeq = 0;

  /** the ask for the lists that is still out (queued at the slow gate or running), by its `askedSeq`: no newer one starts behind it */
  protected askPending: number | null = null;

  /** when each branch or PR was last refreshed, and the lists were */
  protected refreshedAt = new Map<string, number>();

  protected listRefreshedAt = Number.NEGATIVE_INFINITY;

  protected cacheMs: number;

  /**
   * Called after a background write to a story's mark or approval (a PR merged, a head moved): the board drops what it kept
   * so the next poll shows it. Set by the Board.
   */
  onWrite: (() => void) | null = null;

  constructor(
    stories: StoryStore,
    check: PrCheck,
    {
      cacheMs = CACHE_MS,
      checkBranch = ghBranchCheck,
      checkRequested = ghRequestedCheck,
      gate,
      slowGate,
      home,
    }: WatcherOptions = {},
  ) {
    this.stories = stories;
    this.gate = gate;
    const asks = slowGated(slowGate, { check, checkBranch, checkRequested });
    this.check = asks.check;
    this.checkBranch = asks.checkBranch;
    this.checkRequested = asks.checkRequested;
    this.cacheMs = cacheMs;
    this.home = home;
    if (home) {
      // what GitHub said before this start: shown until it answers again, and never fresh (at -Infinity asks again at once)
      this.kept = readGithubAnswers(home);
      for (const [key, entry] of Object.entries(this.kept.branches)) {
        this.branches.set(key, {
          at: Number.NEGATIVE_INFINITY,
          answeredAt: entry.at,
          pr: entry.pr,
          heads: [],
        });
        this.loadedBranches.add(key);
      }
      for (const [key, entry] of Object.entries(this.kept.prs)) {
        this.known.set(key, { at: entry.at, info: entry.info });
      }
      if (this.kept.requested) {
        this.asked = { at: Number.NEGATIVE_INFINITY, list: this.kept.requested.list };
      }
    }
  }

  /** Writes what GitHub said, once for the answers that land in the same turn. A home that can't be written loses only the cold start. */
  protected save(now: number): void {
    if (!this.home) {
      return;
    }
    this.saveAt = Math.max(this.saveAt, now);
    if (this.saving) {
      return;
    }
    this.saving = true;
    queueMicrotask(() => {
      this.saving = false;
      writeGithubAnswers(this.home as string, this.kept, this.saveAt);
    });
  }

  /** How long to wait after the last ask of a PR or branch: the cache time, longer while asks keep failing, forever for one that is gone. */
  protected waitFor(key: string): number {
    const failed = this.failures.get(key);
    if (!failed) {
      return this.cacheMs;
    }
    return failed.gone
      ? Number.POSITIVE_INFINITY
      : Math.max(this.cacheMs, Math.min(this.cacheMs * 2 ** failed.n, MAX_BACKOFF_MS));
  }

  protected failed(key: string, error: unknown): void {
    const before = this.failures.get(key);
    this.failures.set(key, { n: (before?.n ?? 0) + 1, gone: isGone(error) });
  }
}
