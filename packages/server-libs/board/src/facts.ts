/**
 * What a build reads of the Board's main-thread state, as plain data (`BuildFacts`): the stories, what GitHub last said, and the
 * kept git answers, copied once before the stages run. A stage reads the copy and never the watcher, the looks or the story
 * store. What a live read would also have done (asked GitHub, started a git look) is written down as a `Kick` instead, and
 * `applyKicks` does it on the main thread after the build, so a later step can run the build off the main thread.
 */
import { branchKey, prKey } from '@once-upon-a-diff/terms/ids';
import type { ReviewSnapshot } from '@once-upon-a-diff/core/features/review/github-watcher';
import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';
import type { BranchPr, RequestedPr } from '@once-upon-a-diff/core/features/review/github-checks';
import type { InboxStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { GitSnapshot, KeptLooks, LooksSnapshot } from './kept-looks.ts';
import type { PrWatcher } from './stages/pr-watcher.ts';
import type { SessionSources } from './sessions/session-sources.ts';
import type { Scan, WorktreeScanner } from './worktrees/worktrees.ts';
import type { Kick } from './apply-kicks.ts';
import { readStoryWire, refreshedStoryWire, storyRecordsOf } from './story-wire.ts';
import type { StoryRecords, StoryWire } from './story-wire.ts';
import { GitFacts, LookFacts, ScanFacts } from './looks/look-facts.ts';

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

export { applyKicks } from './apply-kicks.ts';
export type { Kick, KickDrain, KickTargets, SlowestKick } from './apply-kicks.ts';
export {
  readStoryWire,
  refreshedStoryWire,
  storyRecordsOf,
  loadStoryRecords,
  type StoryRecords,
  type StoryWire,
} from './story-wire.ts';
export { LookFacts, GitFacts, ScanFacts } from './looks/look-facts.ts';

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
