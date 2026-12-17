/** WorktreeScanner: the background scan that keeps the facts about every worktree on this Mac. */
import { type RunResult, type Runner, runCommand } from '@once-upon-a-diff/adapters/os';
import { gitVia, parseWorktreeEntries } from '@once-upon-a-diff/adapters/git';
import { real } from './worktree-parse.ts';
import type { WorktreeFacts } from './worktree-facts.ts';
import { DISCOVER_MS, REFRESH_MS, SHORT_MS, STATUS_TTL_MS, pool } from './scan-util.ts';
import { RepoTargets } from './scan-targets.ts';
import { WorktreeReader } from './scan-facts.ts';
import { discoverMains } from './scan-discover.ts';
import { carrySize, measureSizes } from './scan-sizes.ts';
import { listRepos } from './scan-list.ts';
import { loadSavedItems, saveItems } from './scan-store.ts';
import type { MainInfo, Scan, ScannerOptions } from './scan-types.ts';

export type { Scan, ScannerOptions } from './scan-types.ts';

export class WorktreeScanner {
  private home: string;
  private dirs: () => string[];
  private onChange: () => void;
  private run: Runner;
  private now: () => number;
  private mains = new Map<string, MainInfo>();
  private discoveredAt = 0;
  private items = new Map<string, WorktreeFacts>();
  private prunable: Scan['prunable'] = [];
  private seeds: string[] = [];
  private finishedAt: number | null = null;
  private running: Promise<void> | null = null;
  private sizing: Promise<void> | null = null;
  private lastStart = 0;
  private lastLength = 0;
  private targets: RepoTargets;
  private reader: WorktreeReader;
  /** paths just removed and when, so a scan that began before cannot bring them back */
  private forgotten = new Map<string, number>();

  constructor(options: ScannerOptions) {
    this.home = options.home;
    this.dirs = options.dirs;
    this.onChange = options.onChange ?? (() => undefined);
    this.run = options.run ?? runCommand;
    this.now = options.now ?? Date.now;
    this.targets = new RepoTargets((cwd, args, timeoutMs) => this.git(cwd, args, timeoutMs));
    this.reader = new WorktreeReader(
      (cwd, args, timeoutMs) => this.git(cwd, args, timeoutMs),
      this.targets,
      this.now,
    );
    for (const item of loadSavedItems(this.home)) {
      this.items.set(item.path, item);
    }
  }

  /** What the scanner knows now. Memory only. */
  read(): Scan {
    return {
      finished: this.finishedAt,
      scanning: !!this.running,
      items: [...this.items.values()],
      prunable: this.prunable,
    };
  }

  /** The facts of a worktree the scanner lists, by path. */
  find(dir: string): WorktreeFacts | null {
    const wanted = real(dir);
    for (const item of this.items.values()) {
      if (item.path === dir || real(item.path) === wanted) {
        return item;
      }
    }
    return null;
  }

  /** Forgets a worktree (it was just removed). */
  forget(dir: string): void {
    const found = this.find(dir);
    if (found) {
      this.items.delete(found.path);
      this.forgotten.set(found.path, this.now());
      this.onChange();
    }
  }

  /** A removal failed: the worktree shows "needs attention" and Clean up is not offered for it again. */
  markAttention(dir: string, message: string): void {
    const found = this.find(dir);
    if (found) {
      found.attention = message;
      this.save();
      this.onChange();
    }
  }

  /**
   * Starts a scan in the background unless one is running or the last was lately; `seeds` are folders of repos the
   * board knows of. Never waits.
   */
  kick(seeds: string[] = []): void {
    this.seeds = seeds;
    const now = this.now();
    if (this.running || now - this.lastStart < Math.max(REFRESH_MS, this.lastLength * 3)) {
      return;
    }
    this.lastStart = now;
    const started = this.now();
    this.running = this.scan()
      .catch(() => undefined)
      .finally(() => {
        this.lastLength = this.now() - started;
        this.running = null;
        this.finishedAt = this.now();
        this.save();
        this.onChange();
        this.startSizing();
      });
  }

  /** Resolves when the scan in flight and the size run behind it are done (tests). */
  async idle(): Promise<void> {
    while (this.running ?? this.sizing) {
      await (this.running ?? this.sizing);
    }
  }

  private git(cwd: string, args: string[], timeoutMs = SHORT_MS): Promise<RunResult> {
    return gitVia(this.run, cwd, args, timeoutMs);
  }

  private save(): void {
    saveItems(this.home, this.finishedAt, [...this.items.values()]);
  }

  private async scan(): Promise<void> {
    if (!this.mains.size || this.now() - this.discoveredAt > DISCOVER_MS) {
      this.mains = await discoverMains(this.seeds, this.dirs(), (cwd, args, timeoutMs) =>
        this.git(cwd, args, timeoutMs),
      );
      this.discoveredAt = this.now();
    }
    const began = this.now();
    const { next, prunable, queue } = await listRepos(
      [...this.mains.values()],
      this.items,
      (cwd, args, timeoutMs) => this.git(cwd, args, timeoutMs),
      this.targets,
    );
    // stage 1: the cheap facts, and merged or superseded
    await pool(queue, 4, async ({ entry, main, targets }) => {
      next.set(
        entry.path,
        await this.reader.cheap(entry, main, targets, this.items.get(entry.path)),
      );
    });
    // a worktree removed while this scan ran stays gone, and a forgotten path git no longer lists is let go
    for (const [gone, when] of this.forgotten) {
      if (when >= began) {
        next.delete(gone);
      } else if (!queue.some((one) => one.entry.path === gone)) {
        this.forgotten.delete(gone);
      }
    }
    this.targets.trim();
    this.reader.trim();
    // a du that ended meanwhile wrote to the item being replaced
    for (const [path, item] of next) {
      carrySize(this.items.get(path), item);
    }
    this.items = next;
    this.prunable = prunable;
    this.onChange();
    await this.slowFacts();
  }

  /** Stage 2: clean or dirty, for those not looked at lately (or whose HEAD moved). */
  private async slowFacts(): Promise<void> {
    const now = this.now();
    const due = [...this.items.values()].filter(
      (item) =>
        item.statusAt === null ||
        now - item.statusAt > STATUS_TTL_MS ||
        item.statusHead !== item.head,
    );
    await pool(due, 2, async (item) => {
      await this.reader.status(item);
    });
    this.onChange();
  }

  private startSizing(): void {
    if (this.sizing) {
      return;
    }
    this.sizing = measureSizes(() => this.items, this.run, this.now)
      .catch(() => undefined)
      .finally(() => {
        this.sizing = null;
        this.save();
        this.onChange();
      });
  }

  /**
   * The facts of one worktree worked out now, not from what was kept: the cleanup endpoint's own look. null when git
   * no longer lists it. The status is taken afresh and a timeout leaves it unknown.
   */
  async refreshOne(dir: string): Promise<WorktreeFacts | null> {
    const known = this.find(dir);
    if (!known) {
      return null;
    }
    const main = this.mains.get(real(known.main)) ?? {
      path: known.main,
      repo: known.repo,
      branch: known.mainBranch,
    };
    const listed = await this.git(main.path, ['worktree', 'list', '--porcelain']);
    if (listed.code !== 0) {
      return null;
    }
    const entry = parseWorktreeEntries(listed.stdout)
      .slice(1)
      .find((one) => one.path === known.path);
    if (!entry || entry.prunable) {
      return null;
    }
    const targets = await this.targets.targetsOf(main);
    const fresh = await this.reader.cheap(entry, main, targets, {
      ...known,
      statusAt: null,
      loaded: false,
    });
    fresh.ignored = [];
    fresh.stories = [];
    fresh.modified = null;
    fresh.untracked = null;
    fresh.statusAt = null;
    await this.reader.status(fresh);
    carrySize(this.items.get(fresh.path), fresh);
    this.items.set(fresh.path, fresh);
    this.onChange();
    return fresh;
  }
}
