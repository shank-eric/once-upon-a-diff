import { AHEAD_MS, BRANCH_CACHE_MS, TIP_MS } from './constants.ts';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { BoardOptions } from './options.ts';
import type { SpawnGate } from './spawn-gate.ts';

/** The kept answers of the sync looks as plain data: what a build reads (facts.ts). */
export interface LooksSnapshot {
  aheads: Map<string, number | null>;
  /** the keys of `aheads` whose branch was rewritten: origin's tip is not behind the head (a force-push is the way on) */
  diverged: Set<string>;
  moves: Map<string, boolean | null>;
  lastMoved: Map<string, boolean>;
  tips: Map<string, string | null>;
  /** the keys whose live look would start nothing now (a read of one needs no kick): taken at snapshot time with the live look's own tests */
  fresh: { tips: Set<string>; aheads: Set<string>; moves: Set<string> };
}

/** The kept git answers (branch, repo, worktrees, landing) as plain data, with the time each was kept: what a build reads (facts.ts `GitFacts`). */
export interface GitSnapshot {
  branches: Map<string, { at: number; branch: string | null }>;
  trees: Map<string, { at: number; list: Worktree[] }>;
  landed: Map<string, { at: number; merged: boolean; mergedAt: number | null }>;
  /** the last answer of `repoOf` per folder, whether it came in time, and whether it is still fresh (no look needed yet) */
  repos: Map<string, { repo: string | null; answered: boolean; fresh: boolean }>;
}

/** A git question a build found no kept answer for: asked by `KeptLooks.fill`, then the build runs again. */
export type GitMiss =
  | { call: 'branchOf'; args: [string, number] }
  | { call: 'repoOf'; args: [string] }
  | { call: 'worktreesOf'; args: [string, number] }
  | { call: 'mergedLocally'; args: [Worktree[], string, number] };

/** Whether the live look of a tip starts nothing: one is in flight, or it was looked at less than TIP_MS ago. */
export const tipFresh = (kept: { at: number; asking: boolean }, now: number) =>
  kept.asking || now - kept.at < TIP_MS;
/** Whether the live look of a branch's ahead count starts nothing: it was looked at less than AHEAD_MS ago. */
export const aheadFresh = (kept: { at: number }, now: number) => now - kept.at < AHEAD_MS;
/** Whether the live look of a moved-past pair starts nothing: in flight, answered (an answer is immutable), or tried less than BRANCH_CACHE_MS ago. */
export const moveFresh = (
  kept: { at: number; asking: boolean; moved: boolean | null },
  now: number,
) => kept.asking || kept.moved !== null || now - kept.at < BRANCH_CACHE_MS;

/** What the looks need of the Board: its home, its options, and the two ways to drop the kept snapshot. */
export interface LooksHost {
  home: string;
  options: BoardOptions;
  /** starts the looks' git calls a few at a time, one per turn of the loop (default: a SpawnGate of its own) */
  gate?: SpawnGate;
  /** starts the calls that can take many seconds (the ahead look's `ls-remote`), so they never hold a slot of `gate` (default: a SpawnGate of SLOW_CAP of its own) */
  slowGate?: SpawnGate;
  invalidate(): void;
  invalidateSoft(): void;
}

export interface LookEnv {
  host: LooksHost;
  slowGate: SpawnGate;
  track(look: Promise<unknown>): void;
  saveLooks(): void;
  spawned<Args extends unknown[], Answer>(
    injected: ((...args: Args) => Promise<Answer>) | undefined,
    real: (...args: Args) => Promise<Answer>,
  ): (...args: Args) => Promise<Answer>;
}
