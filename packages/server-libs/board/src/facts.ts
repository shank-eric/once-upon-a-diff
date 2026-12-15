/**
 * What a build reads of the Board's main-thread state, as plain data (`BuildFacts`): the stories, what GitHub last said, and the
 * kept git answers, copied once before the stages run. A stage reads the copy and never the watcher, the looks or the story
 * store. What a live read would also have done (asked GitHub, started a git look) is written down as a `Kick` instead, and
 * `applyKicks` does it on the main thread after the build, so a later step can run the build off the main thread.
 */
import { branchKey, prKey } from '@once-upon-a-diff/terms/ids';
import type { ReviewSnapshot } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { StoredStoryList } from '@once-upon-a-diff/core/features/review/story-lists';
import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';
import type { BranchPr, RequestedPr } from '@once-upon-a-diff/core/features/review/github-checks';
import type { InboxStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryStateReader } from '@once-upon-a-diff/stories/types';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { isLocalStory } from '@once-upon-a-diff/core/features/review/story-lists';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { repoOfCheckoutKnown } from '@once-upon-a-diff/foundation/repos';
import { landingKey, movedAnswer } from './looks-rules.ts';
import type { GitMiss, GitSnapshot, KeptLooks, LooksSnapshot } from './kept-looks.ts';
import { BRANCH_CACHE_MS } from './constants.ts';
import type { PrWatcher } from './stages/pr-watcher.ts';
import type { GitReads, SyncLooks } from './stages/types.ts';
import type { SessionSources } from './sessions/session-sources.ts';
import type { Scan, WorktreeScanner } from './worktrees/worktrees.ts';

/** The state files of a story the build reads (story-lists.ts and the review record). */
const STORY_STATE_FILES = ['merged.json', 'position.json', 'review.json', PR_DRAFT_FILE];

/** The stories a build reads: their list and the state files it asks for, read once. A file not read here answers its fallback. */
export interface StoryRecords extends StoryStateReader {
  list(): StoredStoryList;
  /** the GitHub repo of a local story's checkout, as the main thread knew it when the build began */
  repoOf(dir: string | null | undefined): string | null;
}

/** The stories a build reads as plain data: the list and the state files read once (what a worker thread is sent). */
export interface StoryWire {
  home: string;
  list: StoredStoryList;
  states: Map<string, unknown>;
  /** each local story's checkout (meta.json's repo_path) and its repo, resolved on the main thread: a worker's own repo cache starts empty */
  repos: Map<string, string | null>;
}

/** Lists the stories and reads their state files once. */
export function readStoryWire(stories: StoryStore): StoryWire {
  const list = stories.list();
  const states = new Map<string, unknown>();
  for (const story of list) {
    for (const name of STORY_STATE_FILES) {
      states.set(`${story.id}\0${name}`, stories.readState(story.id, name, null));
    }
  }
  const repos = new Map<string, string | null>();
  for (const story of list) {
    if (isLocalStory(story)) {
      const { repo_path: checkout } = readMeta(story.dir);
      if (checkout && !repos.has(checkout)) {
        repos.set(checkout, repoOfCheckoutKnown(checkout));
      }
    }
  }
  return { home: stories.home, list, states, repos };
}

/** A later pass asks again for the repos that were unknown (null) on the pass before: a checkout's repo may have been learned since. */
export function refreshedStoryWire(wire: StoryWire): StoryWire {
  const repos = new Map(wire.repos);
  for (const [checkout, repo] of repos) {
    if (repo === null) {
      repos.set(checkout, repoOfCheckoutKnown(checkout));
    }
  }
  return { ...wire, repos };
}

/** The records of a build whose stories are read in the worker: the main thread's copy of the facts has none, and asking it is a bug. */
const STORIES_IN_WORKER: StoryRecords = {
  home: '',
  list: () => {
    throw new Error('the stories of this build are read in the worker (FactsWire.stories is null)');
  },
  repoOf: () => null,
  readState: () => {
    throw new Error('the stories of this build are read in the worker (FactsWire.stories is null)');
  },
};

/** The records a build reads, over their plain data. */
export function storyRecordsOf(wire: StoryWire | null): StoryRecords {
  if (!wire) {
    return STORIES_IN_WORKER;
  }
  return {
    home: wire.home,
    list: () => wire.list,
    repoOf: (dir) => (dir ? (wire.repos.get(dir) ?? null) : null),
    readState: <T>(id: string, name: string, fallback: T) =>
      (wire.states.get(`${id}\0${name}`) as T | null | undefined) ?? fallback,
  };
}

/** Lists the stories and reads their state files once, for the build. */
export function loadStoryRecords(stories: StoryStore): StoryRecords {
  return storyRecordsOf(readStoryWire(stories));
}

/** A read that would also have started something on the main thread, written down to be done after the build. */
export type Kick =
  | { on: 'review'; call: 'kick'; args: [InboxStory[], number] }
  | { on: 'review'; call: 'kickInfo'; args: [string, number, number] }
  | { on: 'review'; call: 'kickBranch'; args: [string, string, string, number, string[]?] }
  | { on: 'review'; call: 'kickLocal'; args: [LocalEntry[], number] }
  | { on: 'review'; call: 'kickRequested'; args: [number] }
  | { on: 'looks'; call: 'tipOf'; args: [string, string] }
  | { on: 'looks'; call: 'aheadFor'; args: Parameters<SyncLooks['aheadFor']> }
  | { on: 'looks'; call: 'movedPast'; args: Parameters<SyncLooks['movedPast']> }
  | { on: 'looks'; call: 'branchOf'; args: [string, number] }
  | { on: 'looks'; call: 'repoOf'; args: [string] }
  | { on: 'looks'; call: 'worktreesOf'; args: [string, number] }
  | { on: 'looks'; call: 'mergedLocally'; args: [Worktree[], string, number] }
  | { on: 'scanner'; call: 'kick'; args: [string[]] };

/** The GitHub watcher as a build sees it: reads answer from the copy, kicks are written down. */
export class ReviewFacts implements PrWatcher {
  private data: ReviewSnapshot;

  private kicks: Kick[];

  constructor(data: ReviewSnapshot, kicks: Kick[]) {
    this.data = data;
    this.kicks = kicks;
  }

  snapshot(): ReviewSnapshot {
    return this.data;
  }

  kick(stories: InboxStory[], now: number): void {
    this.kicks.push({ on: 'review', call: 'kick', args: [stories, now] });
  }

  kickInfo(repo: string, number: number, now: number): void {
    this.kicks.push({ on: 'review', call: 'kickInfo', args: [repo, number, now] });
  }

  kickBranch(repo: string, branch: string, checkout: string, now: number, heads?: string[]): void {
    this.kicks.push({
      on: 'review',
      call: 'kickBranch',
      args: [repo, branch, checkout, now, heads],
    });
  }

  /** One kick per story: a kick is never cut in the middle, so a whole list in one would run every story in one turn. */
  kickLocal(list: LocalEntry[], now: number): void {
    for (const entry of list) {
      this.kicks.push({ on: 'review', call: 'kickLocal', args: [[entry], now] });
    }
  }

  kickRequested(now: number): void {
    this.kicks.push({ on: 'review', call: 'kickRequested', args: [now] });
  }

  requested(): RequestedPr[] {
    return this.data.requested;
  }

  info(repo: string, number: number): PrInfo | null {
    return this.data.infos.get(prKey(repo, number))?.info || null;
  }

  infoAt(repo: string, number: number): number | null {
    return this.data.infos.get(prKey(repo, number))?.at ?? null;
  }

  branchPr(repo: string, branch: string): BranchPr | null | undefined {
    return this.data.branches.get(branchKey(repo, branch))?.pr;
  }

  branchAt(repo: string, branch: string): number | null {
    return this.data.branches.get(branchKey(repo, branch))?.answeredAt ?? null;
  }
}

/** The kept git answers a build reads without waiting (tips, ahead counts, moved-past pairs), from the copy; each call is written down so the Board starts the look the live call would have. */
export class LookFacts implements SyncLooks {
  private data: LooksSnapshot;

  private kicks: Kick[];

  constructor(data: LooksSnapshot, kicks: Kick[]) {
    this.data = data;
    this.kicks = kicks;
  }

  tipOf = (repo: string, ref: string): string | null => {
    const key = `${repo}\0${ref}`;
    if (!this.data.fresh.tips.has(key)) {
      this.kicks.push({ on: 'looks', call: 'tipOf', args: [repo, ref] });
    }
    return this.data.tips.get(key) ?? null;
  };

  aheadFor: SyncLooks['aheadFor'] = (found, branch) => {
    const key = `${found.checkout}\0${branch}`;
    if (!this.data.fresh.aheads.has(key)) {
      this.kicks.push({ on: 'looks', call: 'aheadFor', args: [found, branch] });
    }
    const count = this.data.aheads.get(key) ?? found.count;
    if (!count) {
      return null;
    }
    return this.data.diverged.has(key)
      ? { count, story: found.story, diverged: true }
      : { count, story: found.story };
  };

  movedPast: SyncLooks['movedPast'] = (checkout, told, tip, defaultBranch) => {
    const key = `${told}\0${tip}`;
    const own = this.data.moves.get(key);
    // a fresh pair's live look starts nothing, but it still keeps the branch's last answer: a changed answer is kicked for that
    const changesLast = own != null && own !== this.data.lastMoved.get(told);
    if (changesLast || !this.data.fresh.moves.has(key)) {
      this.kicks.push({
        on: 'looks',
        call: 'movedPast',
        args: [checkout, told, tip, defaultBranch],
      });
    }
    // as the live look does, an answer of this pair is the branch's last answer from then on in this build
    if (own !== undefined && own !== null) {
      this.data.lastMoved.set(told, own);
    }
    return movedAnswer(own, this.data.lastMoved.get(told));
  };
}

/**
 * The kept git answers as a build reads them (branch, repo, worktrees, landing), from the copy, never waiting. A fresh answer is
 * used; a stale one is used and its refresh is kicked; no answer at all is a `miss`: the build goes on with none, and the Board
 * asks git (`KeptLooks.fill`) and builds again, so the answer is there and the build never waited.
 */
export class GitFacts implements GitReads {
  private data: GitSnapshot;

  private kicks: Kick[];

  readonly misses: GitMiss[] = [];

  /** the branches a landing was asked of before their worktrees were known: `KeptLooks.fill` answers them once it has the worktrees */
  readonly wanted = new Set<string>();

  constructor(data: GitSnapshot, kicks: Kick[]) {
    this.data = data;
    this.kicks = kicks;
  }

  async branchOf(cwd: string, now: number): Promise<string | null> {
    const kept = this.data.branches.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'branchOf', args: [cwd, now] });
      return null;
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'branchOf', args: [cwd, now] });
    }
    return kept.branch;
  }

  async repoOf(cwd: string): Promise<string | null> {
    const kept = this.data.repos.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'repoOf', args: [cwd] });
      return null;
    }
    // the live call looks again each time (the lookup keeps its own answer for REPO_LOOK_MS), so a stale one is looked at again after the build
    if (!kept.fresh) {
      this.kicks.push({ on: 'looks', call: 'repoOf', args: [cwd] });
    }
    return kept.repo;
  }

  repoAnswered(cwd: string): boolean {
    return this.data.repos.get(cwd)?.answered ?? false;
  }

  async worktreesOf(cwd: string, now: number): Promise<Worktree[]> {
    const kept = this.data.trees.get(cwd);
    if (!kept) {
      this.misses.push({ call: 'worktreesOf', args: [cwd, now] });
      return [];
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'worktreesOf', args: [cwd, now] });
    }
    return kept.list;
  }

  async mergedLocally(
    trees: Worktree[],
    branch: string,
    now: number,
  ): Promise<{ at: number | null } | null> {
    const key = landingKey(trees, branch);
    if (!key) {
      this.wanted.add(branch);
      return null;
    }
    const kept = this.data.landed.get(key);
    if (!kept) {
      this.misses.push({ call: 'mergedLocally', args: [trees, branch, now] });
      return null;
    }
    if (now - kept.at >= BRANCH_CACHE_MS) {
      this.kicks.push({ on: 'looks', call: 'mergedLocally', args: [trees, branch, now] });
    }
    return kept.merged ? { at: kept.mergedAt } : null;
  }
}

/** The worktree scanner as a build sees it: what it had when the build started, and a kick written down instead of started. */
export class ScanFacts {
  private scan: Scan;

  private kicks: Kick[];

  constructor(scan: Scan, kicks: Kick[]) {
    this.scan = scan;
    this.kicks = kicks;
  }

  read(): Scan {
    return this.scan;
  }

  kick(seeds: string[] = []): void {
    this.kicks.push({ on: 'scanner', call: 'kick', args: [seeds] });
  }
}

/** Everything a build reads of the main thread, and the kicks it collects. */
export interface BuildFacts {
  stories: StoryRecords;
  review: ReviewFacts;
  looks: LookFacts;
  /** the kept git answers; a question with no answer is in `git.misses` */
  git: GitFacts;
  /** the worktree scanner's items (empty when the worktrees section is off) */
  scan: ScanFacts;
  /** the live sessions and what is read about them (session-sources.ts) */
  sessions: SessionSources;
  kicks: Kick[];
  /** the plain data these were made from: all a worker thread is sent (`factsFromWire` makes them again) */
  wire: FactsWire;
}

/** Everything a build reads of the main thread, as data that structured-clones across a thread. */
export interface FactsWire {
  /** null when the worker reads the stories itself (`PassRunner`): the main thread's loop does not pay for the read */
  stories: StoryWire | null;
  review: ReviewSnapshot;
  looks: LooksSnapshot;
  git: GitSnapshot;
  scan: Scan;
  sessions: SessionSources;
}

/** The facts over their data, with a fresh list of kicks. */
export function factsFromWire(wire: FactsWire): BuildFacts {
  const kicks: Kick[] = [];
  return {
    stories: storyRecordsOf(wire.stories),
    review: new ReviewFacts(wire.review, kicks),
    looks: new LookFacts(wire.looks, kicks),
    git: new GitFacts(wire.git, kicks),
    scan: new ScanFacts(wire.scan, kicks),
    sessions: wire.sessions,
    kicks,
    wire,
  };
}

/** The stories' wire for a pass: read now on the first pass, asked again for the unknown repos on a later one, none when the worker reads them. */
function storiesOfBuild(
  stories: StoryStore | null,
  prior: BuildFacts | undefined,
): StoryWire | null {
  if (!stories) {
    return null;
  }
  return prior?.wire.stories ? refreshedStoryWire(prior.wire.stories) : readStoryWire(stories);
}

/** Copies the main-thread state a build reads. `scanner` is read only when the worktrees section is on. */
export function loadFacts(
  sources: {
    /** null when the worker reads the stories */
    stories: StoryStore | null;
    review: PrWatcher;
    looks: KeptLooks;
    scanner: WorktreeScanner | null;
    sessions: SessionSources;
  },
  prior?: BuildFacts,
): BuildFacts {
  // a build that runs again (git answers came in) keeps the stories and the scan it copied: only the looks and the watcher change
  let scan: Scan = { finished: null, scanning: false, items: [], prunable: [] };
  if (prior) {
    scan = prior.wire.scan;
  } else if (sources.scanner) {
    scan = structuredClone(sources.scanner.read());
  }
  return factsFromWire({
    stories: storiesOfBuild(sources.stories, prior),
    review: sources.review.snapshot(),
    looks: sources.looks.snapshot(),
    git: sources.looks.gitSnapshot(),
    scan,
    sessions: sources.sessions,
  });
}

/** How long kicks start in one go before the rest wait for the next turn of the loop. */
const KICK_SLICE_MS = 10;

/** The most kicks one slice starts, whatever the clock says: a load that slows the clock must not let one slice run many. */
const KICK_SLICE_MAX = 5;

/** What `applyKicks` starts kicks on, and `closed` (the board closing) that stops the drain before its next kick. */
export type KickTargets = {
  review: PrWatcher;
  looks: KeptLooks;
  scanner: Pick<WorktreeScanner, 'kick'>;
  closed?: () => boolean;
};

/** The kick whose start took longest: its `on.call` name and the ms its start call held the loop. */
export type SlowestKick = { name: string; ms: number };

/** What a drain did: kicks started, the main-thread time they took across all slices, the slowest kick, and the errors kicks threw. */
export type KickDrain = {
  started: number;
  busyMs: number;
  slowest: SlowestKick | null;
  errors: unknown[];
};

/**
 * Starts on the main thread what the build's reads would have started, in the order they were made. A kick forks a git or
 * gh child (`child_process` forks on the loop, 100 ms or more each under load), so starting dozens in one tick held the
 * whole bridge: after `KICK_SLICE_MS` of starting (or `KICK_SLICE_MAX` kicks), the rest wait for the loop's next turn. The caller does not wait for
 * the returned drain (it tracks it); a few quick kicks all start before it returns. A kick that throws is recorded in
 * the result and the rest still start; a closed board starts no more.
 */
export async function applyKicks(kicks: Kick[], targets: KickTargets): Promise<KickDrain> {
  const { closed } = targets;
  const drain: KickDrain = { started: 0, busyMs: 0, slowest: null, errors: [] };
  const seen = new Set<string>();
  let sliceStart = performance.now();
  let sliceKicks = 0;
  for (const kick of kicks) {
    if (sliceKicks >= KICK_SLICE_MAX || performance.now() - sliceStart >= KICK_SLICE_MS) {
      drain.busyMs += performance.now() - sliceStart;
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
      sliceKicks = 0;
    }
    if (closed?.()) {
      break;
    }
    // a look, scan or review ask made twice in one build is one (a review kick of one build carries the build's one `now`)
    const key = `${kick.on}\0${kick.call}\0${JSON.stringify(kick.args)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    sliceKicks += 1;
    const kickStart = performance.now();
    try {
      startKick(kick, targets);
      drain.started += 1;
    } catch (error) {
      drain.errors.push(error);
    }
    noteSlowest(drain, kick, performance.now() - kickStart);
  }
  drain.busyMs += performance.now() - sliceStart;
  return drain;
}

/** Keeps the kick whose start held the loop longest. */
function noteSlowest(drain: KickDrain, kick: Kick, took: number): void {
  if (!drain.slowest || took > drain.slowest.ms) {
    drain.slowest = { name: `${kick.on}.${kick.call}`, ms: took };
  }
}

function startKick(kick: Kick, { review, looks, scanner }: KickTargets): void {
  if (kick.on === 'review') {
    (review[kick.call] as (...args: unknown[]) => void)(...kick.args);
  } else if (kick.on === 'scanner') {
    scanner.kick(...kick.args);
  } else {
    // tracked, so `idle()` waits for the look (the repo's lookup waits on a timer and a git child before its own tracking)
    looks.track(
      Promise.resolve(
        (looks.lookups[kick.call] as (...args: unknown[]) => unknown)(...kick.args),
      ).catch(() => undefined),
    );
  }
}
