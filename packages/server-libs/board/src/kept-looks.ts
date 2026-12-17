/** KeptLooks: the board's background looks (branches, worktrees, tips, ahead counts, moved-past pairs) and the file that keeps them. */
import { LOOKS_SAVE_MS, REPO_LOOK_MS, REPO_WAIT_MS } from './constants.ts';
import { lastKnownRepo, repoOfCheckoutAsync } from '@once-upon-a-diff/foundation/repos';
import { readBoardLooks, BoardLooksWriter } from '@once-upon-a-diff/adapters/stores/board-looks';
import type { Lookups } from './stages/types.ts';
import { SLOW_CAP, SpawnGate } from './spawn-gate.ts';
import { AheadLooks } from './ahead-looks.ts';
import { MoveLooks } from './move-looks.ts';
import { TipLooks } from './tip-looks.ts';
import { KeptGit } from './kept-git.ts';
import { fillMisses } from './looks-fill.ts';
import { looksSnapshot } from './looks-snapshot.ts';
import type { GitMiss, GitSnapshot, LookEnv, LooksHost, LooksSnapshot } from './looks-types.ts';

export type { GitMiss, GitSnapshot, LooksHost, LooksSnapshot } from './looks-types.ts';

/** The board's kept answers about checkouts, branches, tips and commits, looked up in the background so a build never waits on git. */
export class KeptLooks {
  private host: LooksHost;

  private gate: SpawnGate;

  private slowGate: SpawnGate;

  private git: KeptGit;

  private aheads: AheadLooks;

  private moves: MoveLooks;

  private tipLooks: TipLooks;

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** the looks file's writes: async and in order, so the flush is off the loop; idle() and close() wait for them */
  private writer: BoardLooksWriter;

  /** every background look in flight (ahead, moved-past, tip, kept-answer, repo, landing), so idle() can wait for them */
  private background = new Set<Promise<unknown>>();

  /** whether `repoOf` last answered for a folder in time, as against the last known repo */
  private repoAnswers = new Map<string, boolean>();

  /** what `repoOf` last answered per folder, for the build's copy */
  private repoKept = new Map<string, { repo: string | null; at: number }>();

  /** what the build stages ask of this Board's caches */
  readonly lookups: Lookups = {
    branchOf: (cwd, now) => this.git.branchOf(cwd, now),
    repoOf: (cwd) => this.repoOf(cwd),
    repoAnswered: (cwd) => this.repoAnswers.get(cwd) ?? false,
    worktreesOf: (cwd, now) => this.git.worktreesOf(cwd, now),
    mergedLocally: (trees, branch, now) => this.git.mergedLocally(trees, branch, now),
    aheadFor: (found, branch) => this.aheads.aheadFor(found, branch),
    tipOf: (repo, ref) => this.tipLooks.tipOf(repo, ref),
    movedPast: (checkout, told, tip, defaultBranch) =>
      this.moves.movedPast(checkout, told, tip, defaultBranch),
  };

  constructor(host: LooksHost) {
    this.host = host;
    this.gate = host.gate ?? new SpawnGate();
    this.slowGate = host.slowGate ?? new SpawnGate(SLOW_CAP);
    this.writer = new BoardLooksWriter(host.home);
    const env: LookEnv = {
      host,
      slowGate: this.slowGate,
      track: (look) => this.track(look),
      saveLooks: () => this.saveLooks(),
      spawned: (injected, real) => this.spawned(injected, real),
    };
    this.git = new KeptGit({ gate: this.gate, host, track: env.track });
    this.aheads = new AheadLooks(env);
    this.moves = new MoveLooks(env);
    this.tipLooks = new TipLooks(env);
    this.loadLooks();
  }

  /** A copy of the kept answers the build reads without waiting (tips, ahead counts, moved-past pairs). */
  snapshot(): LooksSnapshot {
    return looksSnapshot(
      {
        tips: this.tipLooks.kept,
        aheads: this.aheads.kept,
        moves: this.moves.kept,
        lastMoved: this.moves.lastMoved,
      },
      Date.now(),
    );
  }

  /** A copy of the kept git answers (not the tips, aheads and moves: `snapshot`), taken once a build starts. */
  gitSnapshot(): GitSnapshot {
    const now = Date.now();
    return {
      branches: new Map(this.git.branches),
      trees: new Map(this.git.trees),
      landed: new Map(this.git.landed),
      repos: new Map(
        [...this.repoKept].map(([cwd, { repo, at }]) => {
          const answered = this.repoAnswers.get(cwd) ?? false;
          return [cwd, { repo, answered, fresh: answered && now >= at && now - at < REPO_LOOK_MS }];
        }),
      ),
    };
  }

  /** Answers the git questions a build found no kept answer for, so the next build has them (looks-fill.ts). */
  async fill(misses: GitMiss[], wanted: Iterable<string> = [], now = Date.now()): Promise<void> {
    await fillMisses(this.lookups, misses, wanted, now);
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
    this.tipLooks.close();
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
    this.moves.load(looks.moves, Date.now());
    this.tipLooks.load(looks.tips);
    this.aheads.load(looks.aheads);
  }

  /** Writes the looks to the file soon (one write for a burst of answers); a failed write is not the build's problem. */
  private saveLooks(): void {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writer.write({
        moves: this.moves.toFile(),
        tips: this.tipLooks.toFile(),
        aheads: this.aheads.toFile(),
      });
    }, LOOKS_SAVE_MS);
    this.saveTimer.unref?.();
  }
}
