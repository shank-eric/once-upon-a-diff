/** KeptLooks: the board's background looks (branches, worktrees, tips, ahead counts, moved-past pairs) and the file that keeps them. */
import {
  AHEAD_MS,
  BRANCH_CACHE_MS,
  LOOKS_SAVE_MS,
  MOVED_AT_ONCE,
  MOVES_KEEP_MS,
  REPO_LOOK_MS,
  REPO_WAIT_MS,
  TIPS_AT_ONCE,
  TIP_MS,
} from './board/constants.ts';
import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { lastKnownRepo, repoOfCheckoutAsync } from '@once-upon-a-diff/foundation/repos';
import {
  branchMovedPastAsync,
  commitOfAsync,
  isAncestorAsync,
  runGitAsync,
} from '@once-upon-a-diff/adapters/git';
import { aheadOf } from '@once-upon-a-diff/core/features/publishing/pull-request';
import { parseWorktrees } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { readBoardLooks, BoardLooksWriter } from '@once-upon-a-diff/adapters/stores/board-looks';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { landingKey, movedAnswer } from './looks-rules.ts';
import type { Lookups } from './stages/types.ts';
import type { BoardOptions } from './board/options.ts';
import { SLOW_CAP, SpawnGate } from './spawn-gate.ts';

/** The kept answers of the sync looks as plain data (keys as in the maps below): what a build reads (facts.ts). */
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
const tipFresh = (kept: { at: number; asking: boolean }, now: number) =>
  kept.asking || now - kept.at < TIP_MS;
/** Whether the live look of a branch's ahead count starts nothing: it was looked at less than AHEAD_MS ago. */
const aheadFresh = (kept: { at: number }, now: number) => now - kept.at < AHEAD_MS;
/** Whether the live look of a moved-past pair starts nothing: in flight, answered (an answer is immutable), or tried less than BRANCH_CACHE_MS ago. */
const moveFresh = (kept: { at: number; asking: boolean; moved: boolean | null }, now: number) =>
  kept.asking || kept.moved !== null || now - kept.at < BRANCH_CACHE_MS;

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

/** What aheadOf's answer means for a checkout (see the look in `aheadFor`): its count, and whether the branch was rewritten. */
function aheadAnswer(
  answer: number | 'diverged' | null,
  found: { story: string | null; count?: number },
): { count: number | null; diverged: boolean } {
  if (answer !== 'diverged') {
    return { count: answer, diverged: false };
  }
  if (found.story === null) {
    return { count: 0, diverged: false };
  }
  return { count: Math.max(found.count ?? 0, 1), diverged: true };
}

/** The board's kept answers about checkouts, branches, tips and commits, looked up in the background so a build never waits on git. */
export class KeptLooks {
  private host: LooksHost;

  private gate: SpawnGate;

  private slowGate: SpawnGate;

  private branches = new Map<string, { at: number; branch: string | null }>();

  /** whether a branch's commits are in its repo's main checkout (mergedLocally), kept a few seconds */
  private landed = new Map<string, { at: number; merged: boolean; mergedAt: number | null }>();

  /** a checkout's worktrees (git worktree list), kept a few seconds */
  private trees = new Map<string, { at: number; list: Worktree[] }>();

  /** the background looks on kept answers gone stale (refreshKept), by what they look at */
  private refreshing = new Set<string>();

  /** commits ahead of origin per checkout and branch, looked up in the background (kickAhead) */
  private aheads = new Map<string, { at: number; count: number | null; diverged?: true }>();

  /** whether a tip moved past a commit, by the pair of shas (immutable, so an answer is never stale); a null (the look failed or timed out) is asked again after BRANCH_CACHE_MS */
  private moves = new Map<string, { at: number; moved: boolean | null; asking: boolean }>();

  /** where each story's ref was last seen, looked up in the background (tipOf) */
  private tips = new Map<string, { at: number; tip: string | null; asking: boolean }>();

  /** the last answer for a branch's worktree and the commit it was told at, whatever the tip: stands while a new tip's look has no answer yet */
  private lastMoved = new Map<string, boolean>();

  /** when each moves pair was last asked about, for pruning the looks file */
  private movesSeen = new Map<string, number>();

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** the looks file's writes: async and in order, so the flush is off the loop; idle() and close() wait for them */
  private writer: BoardLooksWriter;

  /** every background look in flight (ahead, moved-past, tip, kept-answer, repo, landing), so idle() can wait for them */
  private background = new Set<Promise<unknown>>();

  /** a tip changed since the snapshot was last dropped */
  private tipsMoved = false;

  /** whether `repoOf` last answered for a folder in time, as against the last known repo */
  private repoAnswers = new Map<string, boolean>();

  /** what `repoOf` last answered per folder, for the build's copy */
  private repoKept = new Map<string, { repo: string | null; at: number }>();

  /** what the build stages ask of this Board's caches */
  readonly lookups: Lookups = {
    branchOf: (cwd, now) => this.branchOf(cwd, now),
    repoOf: (cwd) => this.repoOf(cwd),
    repoAnswered: (cwd) => this.repoAnswers.get(cwd) ?? false,
    worktreesOf: (cwd, now) => this.worktreesOf(cwd, now),
    mergedLocally: (trees, branch, now) => this.mergedLocally(trees, branch, now),
    aheadFor: (found, branch) => this.aheadFor(found, branch),
    tipOf: (repo, ref) => this.tipOf(repo, ref),
    movedPast: (checkout, told, tip, defaultBranch) =>
      this.movedPast(checkout, told, tip, defaultBranch),
  };

  constructor(host: LooksHost) {
    this.host = host;
    this.gate = host.gate ?? new SpawnGate();
    this.slowGate = host.slowGate ?? new SpawnGate(SLOW_CAP);
    this.writer = new BoardLooksWriter(host.home);
    this.loadLooks();
  }

  /** A copy of the kept answers the build reads without waiting (tips, ahead counts, moved-past pairs). */
  snapshot(): LooksSnapshot {
    const now = Date.now();
    const freshKeys = <T>(map: Map<string, T>, fresh: (one: T) => boolean) =>
      new Set([...map].filter(([, one]) => fresh(one)).map(([key]) => key));
    const answers = <T>(map: Map<string, T>, pick: (one: T) => unknown) =>
      new Map([...map].map(([key, one]) => [key, pick(one)]));
    return {
      aheads: answers(this.aheads, (one) => one.count) as LooksSnapshot['aheads'],
      diverged: new Set([...this.aheads].filter(([, one]) => one.diverged).map(([key]) => key)),
      moves: answers(this.moves, (one) => one.moved) as LooksSnapshot['moves'],
      lastMoved: new Map(this.lastMoved),
      tips: answers(this.tips, (one) => one.tip) as LooksSnapshot['tips'],
      fresh: {
        tips: freshKeys(this.tips, (one) => tipFresh(one, now)),
        aheads: freshKeys(this.aheads, (one) => aheadFresh(one, now)),
        moves: freshKeys(this.moves, (one) => moveFresh(one, now)),
      },
    };
  }

  /** A copy of the kept git answers (not the tips, aheads and moves: `snapshot`), taken once a build starts. */
  gitSnapshot(): GitSnapshot {
    const now = Date.now();
    return {
      branches: new Map(this.branches),
      trees: new Map(this.trees),
      landed: new Map(this.landed),
      repos: new Map(
        [...this.repoKept].map(([cwd, { repo, at }]) => {
          const answered = this.repoAnswers.get(cwd) ?? false;
          return [cwd, { repo, answered, fresh: answered && now >= at && now - at < REPO_LOOK_MS }];
        }),
      ),
    };
  }

  /**
   * Answers the git questions a build found no kept answer for (waiting for git, as the build once did), so the next build has
   * them. The questions those answers lead to are answered in the same fill: a folder's repo also fills its worktrees, and a
   * worktree list also fills the landing of each branch the build `wanted` a landing for, so a cold build needs one fill.
   */
  async fill(misses: GitMiss[], wanted: Iterable<string> = [], now = Date.now()): Promise<void> {
    const asked = new Map<string, Promise<unknown>>();
    const lists: Worktree[][] = [];
    const ask = (key: string, look: () => Promise<unknown>): Promise<unknown> => {
      let one = asked.get(key);
      if (!one) {
        one = look();
        asked.set(key, one);
      }
      return one;
    };
    const askTrees = (cwd: string, atMs: number) =>
      ask(`trees\0${cwd}`, async () => lists.push(await this.worktreesOf(cwd, atMs)));
    await Promise.all(
      misses.map((miss) => {
        if (miss.call === 'repoOf') {
          return Promise.all([
            this.repoOf(miss.args[0]),
            // the folder's worktrees are asked next whatever its repo is: the build asks them once it knows the folder
            askTrees(miss.args[0], now),
          ]);
        }
        if (miss.call === 'worktreesOf') {
          return askTrees(miss.args[0], miss.args[1]);
        }
        if (miss.call === 'branchOf') {
          return this.branchOf(...miss.args);
        }
        return ask(`landed\0${landingKey(miss.args[0], miss.args[1])}`, () =>
          this.mergedLocally(...miss.args),
        );
      }),
    );
    const branches = [...wanted];
    await Promise.all(
      lists.flatMap((list) =>
        branches.map((branch) => {
          const key = landingKey(list, branch);
          return key ? ask(`landed\0${key}`, () => this.mergedLocally(list, branch, now)) : null;
        }),
      ),
    );
  }

  /** Starts `fill` in the background (a build that ran out of passes) and drops the kept snapshot when it lands. */
  fillLater(misses: GitMiss[], wanted: Iterable<string>, now: number): void {
    this.track(
      this.fill(misses, wanted, now)
        .then(() => this.host.invalidateSoft())
        .catch(() => undefined),
    );
  }

  /** Counts a background look (the board's landing included) among those idle() waits for. */
  track(look: Promise<unknown>): void {
    const done = look.finally(() => this.background.delete(done));
    this.background.add(done);
  }

  /** Whether a background look is in flight. */
  get pending(): boolean {
    return this.background.size > 0;
  }

  /**
   * Resolves once the background looks in flight are in (a look can start another, so it loops) and drops the pending write
   * of the looks (discarded, not saved): a test that is done with its board waits here so no git child or timer outlives it.
   */
  async idle(): Promise<void> {
    while (this.background.size) {
      await Promise.allSettled([...this.background]);
    }
    this.discardSave();
    await this.writer.close();
  }

  /** Waits for the looks file's writes in flight (an armed, not yet started save is left alone, as it always was). */
  close(): Promise<void> {
    return this.writer.close();
  }

  /** Drops the pending write of the looks, unsaved. */
  discardSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /**
   * The GitHub repo of a session's folder, without holding the snapshot up: it waits for the lookup (timed out and
   * kept per folder in config/repos.ts) only a moment, then goes on with what was last known. A lookup that finishes
   * later drops the kept snapshot, so the next one has it.
   */
  private async repoOf(cwd: string): Promise<string | null> {
    const lookup = (this.host.options.repoOf || repoOfCheckoutAsync)(cwd);
    let timer: NodeJS.Timeout | undefined;
    const late = Symbol('late');
    const first = await Promise.race([
      lookup,
      new Promise<typeof late>((resolve) => {
        timer = setTimeout(() => resolve(late), REPO_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    this.repoAnswers.set(cwd, first !== late);
    if (first !== late) {
      this.repoKept.set(cwd, { repo: first, at: Date.now() });
      return first;
    }
    const known = lastKnownRepo(cwd) ?? null;
    // a late answer that is the one already known is no news: it must not drop the board
    this.track(
      lookup
        .then((answer) => {
          if (answer !== known) {
            this.host.invalidateSoft();
          }
        })
        .catch(() => undefined),
    );
    this.repoKept.set(cwd, { repo: known, at: Date.now() });
    return known;
  }

  /** `real` (the adapter's git call) started through the gate; a test's own `injected` call spawns nothing and runs as it is. */
  private spawned<Args extends unknown[], Answer>(
    injected: ((...args: Args) => Promise<Answer>) | undefined,
    real: (...args: Args) => Promise<Answer>,
  ): (...args: Args) => Promise<Answer> {
    return injected ?? ((...args) => this.gate.run(() => real(...args)));
  }

  /** Starts from the looks the last run kept in the home (board-looks.json): moved pairs as answered, tips and aheads with their time. */
  private loadLooks(): void {
    const looks = readBoardLooks(this.host.home);
    const now = Date.now();
    const newest = new Map<string, number>(); // per told: the seen time of the pair that set lastMoved
    for (const [key, one] of Object.entries(looks.moves)) {
      if (now - one.seen < MOVES_KEEP_MS) {
        this.moves.set(key, { at: one.seen, moved: one.moved, asking: false });
        this.movesSeen.set(key, one.seen);
        const told = key.slice(0, key.lastIndexOf('\0'));
        if (one.seen >= (newest.get(told) ?? -1)) {
          newest.set(told, one.seen);
          this.lastMoved.set(told, one.moved);
        }
      }
    }
    for (const [key, one] of Object.entries(looks.tips)) {
      this.tips.set(key, { ...one, asking: false });
    }
    for (const [key, one] of Object.entries(looks.aheads)) {
      this.aheads.set(key, one);
    }
  }

  /** Writes the looks to the file soon (one write for a burst of answers); a failed write is not the build's problem. */
  private saveLooks(): void {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const looks: ReturnType<typeof readBoardLooks> = { moves: {}, tips: {}, aheads: {} };
      for (const [key, one] of this.moves) {
        if (one.moved !== null) {
          looks.moves[key] = { moved: one.moved, seen: this.movesSeen.get(key) ?? one.at };
        }
      }
      for (const [key, one] of this.tips) {
        looks.tips[key] = { at: one.at, tip: one.tip };
      }
      for (const [key, one] of this.aheads) {
        looks.aheads[key] = one.diverged
          ? { at: one.at, count: one.count, diverged: true }
          : { at: one.at, count: one.count };
      }
      this.writer.write(looks);
    }, LOOKS_SAVE_MS);
    this.saveTimer.unref?.();
  }

  /**
   * A PR card's commits ahead of origin, as the checkout of a local story of its branch has them. The look (git
   * ls-remote) runs in the background, at most every AHEAD_MS, and a change drops the kept snapshot. Null when nothing is
   * ahead.
   */
  private aheadFor(
    found: { story: string | null; checkout: string; count?: number },
    branch: string,
  ): BoardCard['ahead'] {
    const key = `${found.checkout}\0${branch}`;
    const kept = this.aheads.get(key);
    const now = Date.now();
    if (!kept || !aheadFresh(kept, now)) {
      // the old answer stays until the new one arrives, and a failed look keeps it
      this.aheads.set(key, { ...kept, at: now, count: kept?.count ?? null });
      this.track(
        // the ls-remote may hang for its 20 s timeout: it waits on the slow gate, never the one the quick looks share
        this.slowGate
          .run(() => (this.host.options.aheadOf ?? aheadOf)(found.checkout, branch))
          .then((answer) => {
            // a diverged branch is an answer too: its commits are ahead of nothing a push can fast-forward. With a local story on
            // it (the one to approve) it counts as at least one, marked rewritten; with none there is no news to push
            const { count, diverged } = aheadAnswer(answer, found);
            const last = this.aheads.get(key);
            const keepsDiverged = diverged || (count === null && !!last?.diverged);
            if (count !== null && (last?.count !== count || !!last?.diverged !== diverged)) {
              this.host.invalidateSoft();
            }
            this.aheads.set(key, {
              at: Date.now(),
              count: count ?? last?.count ?? null,
              ...(keepsDiverged && { diverged: true as const }),
            });
            this.saveLooks();
          })
          .catch(() => undefined),
      );
    }
    // the look at origin is exact once it has answered (0 included); until then the scanner's count, if the caller has one
    const count = kept?.count ?? found.count;
    if (!count) {
      return null;
    }
    return kept?.diverged
      ? { count, story: found.story, diverged: true }
      : { count, story: found.story };
  }

  /**
   * Whether a tip has moved past the commit a story or an author's work was reviewed at (Lookups.movedPast). The look runs in
   * the background (a few at a time, the rest on a later poll), so the board build never waits on git; an answer of true drops
   * the kept snapshot.
   */
  private movedPast(
    checkout: string,
    told: string,
    tip: string,
    defaultBranch: string | null,
  ): boolean | null {
    const key = `${told}\0${tip}`;
    const kept = this.moves.get(key);
    const now = Date.now();
    // no answer for this tip yet: what the branch's last tip answered stands, so the card keeps its column
    const last = this.lastMoved.get(told);
    if (kept && kept.moved !== null) {
      this.movesSeen.set(key, now);
      if (last !== kept.moved) {
        this.lastMoved.set(told, kept.moved);
        this.saveLooks(); // the file keeps which pair was used last
      }
    }
    if (kept && moveFresh(kept, now)) {
      return movedAnswer(kept.moved, last);
    }
    if ([...this.moves.values()].filter((one) => one.asking).length >= MOVED_AT_ONCE) {
      return movedAnswer(kept?.moved, last);
    }
    this.moves.set(key, { at: now, moved: null, asking: true });
    this.movesSeen.set(key, now);
    // the local default branch first: origin's may lag it (never pushed, not fetched), and a patch measured from there would
    // span unrelated commits of the default branch and read a pure rebase as moved
    const bases = defaultBranch ? [defaultBranch, `origin/${defaultBranch}`] : [];
    this.track(
      this.spawned(this.host.options.movedPast, branchMovedPastAsync)(checkout, told, tip, bases)
        .then((moved) => {
          this.moves.set(key, { at: Date.now(), moved, asking: false });
          if (moved !== null) {
            this.lastMoved.set(told, moved);
            this.saveLooks();
          }
          if (moved) {
            this.host.invalidate(); // an approval's branch moved past it: the card leaves Ready to ship on the next poll
          }
        })
        .catch(() => this.moves.set(key, { at: Date.now(), moved: null, asking: false })),
    );
    return movedAnswer(null, last);
  }

  /**
   * Where a story's ref is, as the last background look saw it (Lookups.tipOf). The build never waits on git: the look
   * (git rev-parse) runs a few at a time, at most every TIP_MS for a checkout and ref, and a tip that moved drops the kept
   * snapshot once the lookups in flight are in, so an approval the branch has left lapses on the next poll.
   */
  private tipOf(repo: string, ref: string): string | null {
    const key = `${repo}\0${ref}`;
    const kept = this.tips.get(key);
    const now = Date.now();
    const due = !kept || !tipFresh(kept, now);
    if (due && [...this.tips.values()].filter((one) => one.asking).length < TIPS_AT_ONCE) {
      this.tips.set(key, { at: now, tip: kept?.tip ?? null, asking: true });
      this.askTip(key, repo, ref);
    }
    return kept?.tip ?? null;
  }

  private askTip(key: string, repo: string, ref: string): void {
    const ask = this.spawned(this.host.options.tipOf, commitOfAsync);
    this.track(
      ask(repo, ref).then((answer) => {
        const last = this.tips.get(key);
        // a look git was killed in (under load) keeps the last answer; a ref git can't resolve is null, as on the page (the approval stands)
        const tip = answer.killed ? (last?.tip ?? null) : answer.tip;
        this.tips.set(key, { at: Date.now(), tip, asking: false });
        this.saveLooks();
        if (tip !== (last?.tip ?? null)) {
          this.tipsMoved = true;
        }
        if (this.tipsMoved && ![...this.tips.values()].some((one) => one.asking)) {
          this.tipsMoved = false;
          this.host.invalidate(); // a head that moved changes a card's column (an approval drops); background, so the last board is served while it rebuilds
        }
      }),
    );
  }

  /** A checkout's current branch (null when detached or not a repo), kept a few seconds. */
  private async branchOf(cwd: string, now: number): Promise<string | null> {
    const kept = this.branches.get(cwd);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.branch;
    }
    if (kept) {
      // stale: answer with it and look again in the background, so one build in a few never waits on git
      this.refreshKept(`branch\0${cwd}`, async () => {
        const branch = await this.lookBranch(cwd, kept);
        this.branches.set(cwd, { at: now, branch });
        return branch !== kept.branch;
      });
      return kept.branch;
    }
    const branch = await this.lookBranch(cwd, kept);
    this.branches.set(cwd, { at: now, branch });
    return branch;
  }

  /**
   * Runs `look` in the background for a kept answer gone stale, one per key at a time, and drops the kept snapshot when
   * it says the answer changed (true).
   */
  private refreshKept(key: string, look: () => Promise<boolean>, hard = false): void {
    if (this.refreshing.has(key)) {
      return;
    }
    this.refreshing.add(key);
    this.track(
      look()
        .then((changed) => {
          if (changed) {
            // `hard`: what the look found changes a card's place (a PR arrived), so the next poll waits for a build that shows it
            if (hard) {
              this.host.invalidate();
            } else {
              this.host.invalidateSoft();
            }
          }
        })
        .catch(() => undefined)
        .finally(() => this.refreshing.delete(key)),
    );
  }

  private async lookBranch(
    cwd: string,
    kept: { branch: string | null } | undefined,
  ): Promise<string | null> {
    // symbolic-ref also answers on a branch with no commits yet, and fails when HEAD is detached
    const out = await this.gate.run(() =>
      runGitAsync(cwd, ['symbolic-ref', '--short', 'HEAD'], { timeout: 3000 }),
    );
    // a lookup that timed out under load keeps the last good branch; any other failure (detached, not a repo) is no branch
    let branch: string | null = null;
    if (out.code === 0 && out.stdout.trim()) {
      branch = out.stdout.trim();
    } else if (out.killed) {
      branch = kept?.branch ?? null;
    }
    return branch;
  }

  /** The worktrees of a checkout's repo (every checkout of it, this one included), kept a few seconds; none when it isn't a repo; the last good list when the call times out. */
  private async worktreesOf(cwd: string, now: number): Promise<Worktree[]> {
    const kept = this.trees.get(cwd);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.list;
    }
    if (kept) {
      this.refreshKept(`trees\0${cwd}`, async () => {
        const list = await this.lookWorktrees(cwd, kept.list);
        this.trees.set(cwd, { at: now, list });
        return JSON.stringify(list) !== JSON.stringify(kept.list);
      });
      return kept.list;
    }
    const list = await this.lookWorktrees(cwd, undefined);
    this.trees.set(cwd, { at: now, list });
    return list;
  }

  private async lookWorktrees(cwd: string, kept: Worktree[] | undefined): Promise<Worktree[]> {
    const out = await this.gate.run(() =>
      (this.host.options.worktreeListRun || runGitAsync)(cwd, ['worktree', 'list', '--porcelain'], {
        timeout: this.host.options.worktreeListMs ?? 3000,
      }),
    );
    // a list that timed out under load keeps the last good one, so a card does not lose its worktree for a few seconds;
    // any other failure (git's 128 for a deleted folder or a non-repo) is no list
    let list: Worktree[] = [];
    if (out.code === 0) {
      list = parseWorktrees(out.stdout);
    } else if (out.killed) {
      list = kept ?? [];
    }
    return list;
  }

  /**
   * Whether a branch's work is in the repo's main line with no PR to say so (a fast-forward into the main checkout's
   * branch, as Larmor's work lands): the branch has moved since it was created (its reflog) and its tip is in the main
   * checkout's branch, main or master, local or origin's. A branch with no commits of its own is not merged.
   */
  private async mergedLocally(
    trees: Worktree[],
    branch: string,
    now: number,
  ): Promise<{ at: number | null } | null> {
    const key = landingKey(trees, branch);
    if (!key) {
      return null;
    }
    const main = trees[0];
    const kept = this.landed.get(key);
    if (kept && now - kept.at < BRANCH_CACHE_MS) {
      return kept.merged ? { at: kept.mergedAt } : null;
    }
    if (kept) {
      this.refreshKept(
        `landed\0${key}`,
        async () => {
          const looked = await this.lookMerged(main, branch);
          this.landed.set(key, { at: now, ...looked });
          return looked.merged !== kept.merged || looked.mergedAt !== kept.mergedAt;
        },
        true,
      );
      return kept.merged ? { at: kept.mergedAt } : null;
    }
    const looked = await this.lookMerged(main, branch);
    this.landed.set(key, { at: now, ...looked });
    return looked.merged ? { at: looked.mergedAt } : null;
  }

  private async lookMerged(
    main: Worktree,
    branch: string,
  ): Promise<{ merged: boolean; mergedAt: number | null }> {
    const log = await this.gate.run(() =>
      runGitAsync(main.path, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`], {
        timeout: 3000,
      }),
    );
    const shas = log.code === 0 ? log.stdout.split('\n').filter(Boolean) : [];
    let merged = false;
    let mergedAt: number | null = null;
    if (shas.length > 1 && shas[0] !== shas[shas.length - 1]) {
      const lines = defaultBranchCandidates(main.branch)
        .filter((name) => name !== branch)
        .flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
      for (const line of [...new Set(lines)]) {
        const inLine = await this.gate.run(() =>
          isAncestorAsync(main.path, `refs/heads/${branch}`, line, 3000),
        );
        if (inLine) {
          merged = true;
          break;
        }
      }
      if (merged) {
        // when it landed: the branch tip's commit time (a fast-forward keeps its commits' own times)
        const tip = await this.gate.run(() =>
          runGitAsync(main.path, ['log', '-1', '--format=%ct', `refs/heads/${branch}`], {
            timeout: 3000,
          }),
        );
        const seconds = tip.code === 0 ? Number(tip.stdout.trim()) : NaN;
        mergedAt = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
      }
    }
    return { merged, mergedAt };
  }
}
