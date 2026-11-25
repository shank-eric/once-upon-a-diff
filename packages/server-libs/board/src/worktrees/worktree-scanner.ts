/** WorktreeScanner: the background scan that keeps the facts about every worktree on this Mac. */
import { statSync } from 'node:fs';
import path from 'node:path';
import { repoOfRemote } from '@once-upon-a-diff/foundation/repos';
import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { type RunResult, type Runner, runCommand } from '@once-upon-a-diff/adapters/os';
import { gitVia, parseWorktreeEntries, type WorktreeEntry } from '@once-upon-a-diff/adapters/git';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { foldersWithGit, hiddenWorktree, irreplaceableIgnored, real } from './worktree-parse.ts';
import type { WorktreeFacts } from './worktree-facts.ts';

const SHORT_MS = 5000;
const STATUS_MS = 15000;
const SIZE_MS = 120000;
/** how long a scan's answers are kept before the next scan starts (it waits at least three times the last scan's length) */
const REFRESH_MS = 60 * 1000;
const DISCOVER_MS = 10 * 60 * 1000;
const STATUS_TTL_MS = 5 * 60 * 1000;
const SIZE_TTL_MS = 60 * 60 * 1000;

const MAX_CHERRY = 300;

interface MainInfo {
  path: string;
  repo: string | null;
  branch: string | null;
}

interface Target {
  ref: string;
  sha: string;
}

/**
 * What a branch counts as merged into: the default branch (local and origin's) and the main checkout's own branch when
 * that is built on the default. The main checkout's detached HEAD is never a target: a commit only it holds is one
 * rebuilt checkout from being lost.
 */
interface Targets {
  defaultBranch: string | null;
  list: Target[];
}

export interface Scan {
  /** when the last scan finished (ms), null before the first */
  finished: number | null;
  scanning: boolean;
  items: WorktreeFacts[];
  prunable: { path: string; repo: string | null; line: string }[];
}

export interface ScannerOptions {
  home: string;
  /** config.json's checkout_dirs */
  dirs: () => string[];
  /** called when what read() returns changed */
  onChange?: () => void;
  run?: Runner;
  now?: () => number;
}

/** Runs `fn` over `items`, at most `size` at once. */
async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await work(item).catch(() => undefined);
      }
    }),
  );
}

/** The branch a ref names (`refs/heads/x` or `refs/remotes/origin/x`). */
const branchOfRef = (ref: string): string => ref.replace(/^refs\/(heads|remotes\/origin)\//, '');

const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value : null);

/** What an earlier scan saved of a worktree. What an earlier bridge saved is not a clean or dirty answer until a status confirms it. */
function savedFacts(before: WorktreeFacts | undefined) {
  const fresh = !before?.loaded;
  return {
    modified: fresh ? (before?.modified ?? null) : null,
    untracked: fresh ? (before?.untracked ?? null) : null,
    statusHead: before?.statusHead ?? null,
    statusAt: fresh ? (before?.statusAt ?? null) : null,
    sizeKb: before?.sizeKb ?? null,
    sizeAt: before?.sizeAt ?? null,
    ignored: fresh ? (before?.ignored ?? []) : [],
    ...(before?.attention ? { attention: before.attention } : {}),
  };
}

/** When a folder was created, null when the platform does not say or the folder is gone. */
function birthOf(dir: string): number | null {
  try {
    return statSync(dir).birthtimeMs || null;
  } catch {
    return null;
  }
}

/** A check that timed out keeps the last answer for the same tip: a branch must not read unknown for one scan. */
function keptOutcome(
  before: WorktreeFacts | undefined,
  tip: string | null,
): { merged: boolean; superseded: boolean } | null {
  return before && before.head === tip && before.merged !== null && before.superseded !== null
    ? { merged: before.merged, superseded: before.superseded }
    : null;
}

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
  private lastStart = 0;
  private lastLength = 0;
  /** merged and superseded answers, by tip and targets */
  private judged = new Map<string, { merged: boolean; superseded: boolean }>();
  /** whether a branch has never moved, by branch and tip */
  private unmovedBy = new Map<string, boolean>();
  /** paths just removed and when, so a scan that began before cannot bring them back */
  private forgotten = new Map<string, number>();

  constructor(options: ScannerOptions) {
    this.home = options.home;
    this.dirs = options.dirs;
    this.onChange = options.onChange ?? (() => undefined);
    this.run = options.run ?? runCommand;
    this.now = options.now ?? Date.now;
    const saved = readJson<{ at?: number; items?: WorktreeFacts[] }>(this.file(), {}) || {};
    for (const item of Array.isArray(saved.items) ? saved.items : []) {
      if (item && typeof item.path === 'string' && typeof item.main === 'string') {
        // what an earlier bridge saw of clean or dirty is not an answer until a status confirms it
        this.items.set(item.path, { ...item, modified: null, untracked: null, loaded: true });
      }
    }
  }

  private file(): string {
    return path.join(this.home, 'worktrees.json');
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
      });
  }

  /** Resolves when the scan in flight is done (tests). */
  async idle(): Promise<void> {
    while (this.running) {
      await this.running;
    }
  }

  private git(cwd: string, args: string[], timeoutMs = SHORT_MS): Promise<RunResult> {
    return gitVia(this.run, cwd, args, timeoutMs);
  }

  private save(): void {
    try {
      ensureDir(this.home);
      writeJsonAtomic(this.file(), { at: this.finishedAt, items: [...this.items.values()] });
    } catch {
      /* a convenience */
    }
  }

  private async scan(): Promise<void> {
    if (!this.mains.size || this.now() - this.discoveredAt > DISCOVER_MS) {
      await this.discover();
    }
    const next = new Map<string, WorktreeFacts>();
    const prunable: Scan['prunable'] = [];
    const queue: { entry: WorktreeEntry; main: MainInfo; targets: Targets }[] = [];
    const began = this.now();
    await pool([...this.mains.values()], 4, async (main) => {
      const listed = await this.git(main.path, ['worktree', 'list', '--porcelain']);
      if (listed.code !== 0) {
        // keep what was known of this repo
        for (const [key, item] of this.items) {
          if (item.main === main.path) {
            next.set(key, item);
          }
        }
        return;
      }
      const entries = parseWorktreeEntries(listed.stdout);
      const targets = await this.targetsOf(main);
      for (const entry of entries.slice(1)) {
        if (entry.prunable) {
          prunable.push({
            path: entry.path,
            repo: main.repo,
            line: `git -C ${main.path} worktree prune`,
          });
        } else if (!hiddenWorktree(entry.path)) {
          queue.push({ entry, main, targets });
        }
      }
    });
    // stage 1: the cheap facts, and merged or superseded
    await pool(queue, 4, async ({ entry, main, targets }) => {
      next.set(entry.path, await this.cheap(entry, main, targets, this.items.get(entry.path)));
    });
    // a worktree removed while this scan ran stays gone, and a forgotten path git no longer lists is let go
    for (const [gone, when] of this.forgotten) {
      if (when >= began) {
        next.delete(gone);
      } else if (!queue.some((one) => one.entry.path === gone)) {
        this.forgotten.delete(gone);
      }
    }
    if (this.judged.size > 2000) {
      this.judged.clear();
    }
    if (this.unmovedBy.size > 2000) {
      this.unmovedBy.clear();
    }
    this.items = next;
    this.prunable = prunable;
    this.onChange();
    // stage 2: clean or dirty, for those not looked at lately (or whose HEAD moved)
    const now = this.now();
    const due = [...this.items.values()].filter(
      (item) =>
        item.statusAt === null ||
        now - item.statusAt > STATUS_TTL_MS ||
        item.statusHead !== item.head,
    );
    await pool(due, 2, async (item) => {
      await this.status(item);
    });
    this.onChange();
    // stage 3: size, one at a time
    const sized = [...this.items.values()].filter(
      (item) => item.sizeAt === null || now - item.sizeAt > SIZE_TTL_MS,
    );
    await pool(sized, 1, async (item) => {
      const out = await this.run('du', ['-sk', item.path], SIZE_MS);
      const kilobytes = out.code === 0 ? Number.parseInt(out.stdout) : NaN;
      if (Number.isFinite(kilobytes)) {
        item.sizeKb = kilobytes;
        item.sizeAt = this.now();
      }
    });
  }

  /** The main checkouts of the repos with linked worktrees. */
  private async discover(): Promise<void> {
    const candidates = new Set<string>(this.seeds);
    for (const dir of this.dirs()) {
      for (const found of await foldersWithGit(dir, 2)) {
        candidates.add(found);
      }
    }
    const mains = new Map<string, MainInfo>();
    await pool([...candidates], 4, async (dir) => {
      const listed = await this.git(dir, ['worktree', 'list', '--porcelain']);
      if (listed.code !== 0) {
        return;
      }
      const entries = parseWorktreeEntries(listed.stdout);
      if (entries.length < 2) {
        return;
      }
      const key = real(entries[0].path);
      if (mains.has(key)) {
        return;
      }
      const remote = await this.git(entries[0].path, ['remote', 'get-url', 'origin']);
      mains.set(key, {
        path: entries[0].path,
        repo: remote.code === 0 ? repoOfRemote(remote.stdout) : null,
        branch: entries[0].branch,
      });
    });
    this.mains = mains;
    this.discoveredAt = this.now();
  }

  /**
   * What the repo's work is merged into (see Targets). The default branch is origin/HEAD's, else init.defaultBranch, else
   * main or master, whichever has a ref.
   */
  private async targetsOf(main: MainInfo): Promise<Targets> {
    const names: string[] = [];
    const origin = await this.git(main.path, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'refs/remotes/origin/HEAD',
    ]);
    const fromOrigin = origin.code === 0 ? origin.stdout.trim().replace(/^origin\//, '') : '';
    if (fromOrigin) {
      names.push(fromOrigin);
    }
    const init = await this.git(main.path, ['config', '--get', 'init.defaultBranch']);
    if (init.code === 0 && init.stdout.trim()) {
      names.push(init.stdout.trim());
    }
    let list = await this.lookupTargets(main, [...new Set(names)]);
    let defaultBranch: string | null = null;
    if (list.length) {
      defaultBranch = branchOfRef(list[0].ref);
    } else {
      list = await this.lookupTargets(main, defaultBranchCandidates());
      defaultBranch = list.length ? branchOfRef(list[0].ref) : null;
    }
    await this.addCheckedOutBranch(main, list);
    return { defaultBranch, list };
  }

  /** The refs, local and on origin, of these branch names, with the commit each is at. */
  private async lookupTargets(main: MainInfo, candidates: string[]): Promise<Target[]> {
    const found: Target[] = [];
    if (!candidates.length) {
      return found;
    }
    const refs = await this.git(main.path, [
      'for-each-ref',
      '--format=%(objectname) %(refname)',
      ...candidates.flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]),
    ]);
    for (const line of refs.code === 0 ? refs.stdout.split('\n') : []) {
      const [sha, ref] = line.trim().split(' ');
      if (sha && ref) {
        found.push({ ref, sha });
      }
    }
    return found;
  }

  /** The main checkout's own branch joins the targets when it is built on one of them: work in it is not lost. */
  private async addCheckedOutBranch(main: MainInfo, list: Target[]): Promise<void> {
    const attached = await this.git(main.path, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const branch = attached.code === 0 ? attached.stdout.trim() : '';
    if (!branch || list.some((target) => target.ref === `refs/heads/${branch}`)) {
      return;
    }
    const tip = await this.git(main.path, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ]);
    const sha = tip.code === 0 ? tip.stdout.trim() : '';
    const builtOn = list.length
      ? await Promise.all(
          list.map((target) =>
            this.git(main.path, ['merge-base', '--is-ancestor', target.sha, sha]),
          ),
        )
      : [];
    if (sha && builtOn.some((check) => check.code === 0)) {
      list.push({ ref: `refs/heads/${branch}`, sha });
    }
  }

  private async cheap(
    entry: WorktreeEntry,
    main: MainInfo,
    targets: Targets,
    before: WorktreeFacts | undefined,
  ): Promise<WorktreeFacts> {
    const dir = entry.path;
    const ref = entry.branch && !entry.detached ? `refs/heads/${entry.branch}` : 'HEAD';
    const [date, unpushed] = await Promise.all([
      this.git(dir, ['log', '-1', '--format=%ct', 'HEAD']),
      this.git(dir, ['rev-list', '--count', ref, '--not', '--remotes', '--']),
    ]);
    const seconds = date.code === 0 ? Number(date.stdout.trim()) : NaN;
    const tip = entry.head;
    const outcome =
      (tip ? await this.mergeState(main, targets, entry, tip) : null) ?? keptOutcome(before, tip);
    const branch = entry.detached ? null : entry.branch;
    const onRemote = await this.onRemote(main, branch, tip);
    const reachable = await this.reachableOf(entry, main, tip);
    return {
      path: dir,
      main: main.path,
      mainBranch: main.branch,
      repo: main.repo,
      branch,
      head: tip,
      detached: entry.detached,
      locked: entry.locked,
      lastCommitMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
      created: birthOf(dir),
      unmoved: entry.branch && tip ? await this.neverMoved(main, entry.branch, tip) : false,
      ...savedFacts(before),
      unpushed: unpushed.code === 0 ? finiteOrNull(Number.parseInt(unpushed.stdout)) : null,
      defaultBranch: targets.defaultBranch,
      merged: outcome ? outcome.merged : null,
      superseded: outcome ? outcome.superseded : null,
      onRemote,
      reachable,
    };
  }

  /** A branch's commits are safe; a detached HEAD's only if some branch reaches it (null: not known). */
  private async reachableOf(
    entry: WorktreeEntry,
    main: MainInfo,
    tip: string | null,
  ): Promise<boolean | null> {
    if (!entry.detached) {
      return true;
    }
    return tip ? await this.reaches(main, tip) : null;
  }

  /** Whether origin has the branch at this commit. */
  private async onRemote(
    main: MainInfo,
    branch: string | null,
    tip: string | null,
  ): Promise<boolean> {
    if (!branch) {
      return false;
    }
    const remote = await this.git(main.path, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/remotes/origin/${branch}`,
    ]);
    return remote.code === 0 && !!tip && remote.stdout.trim() === tip;
  }

  /** Whether some branch, local or remote, reaches a commit (a detached HEAD's commits are safe only if one does). null: could not tell. */
  private async reaches(main: MainInfo, sha: string): Promise<boolean | null> {
    const out = await this.git(main.path, [
      'for-each-ref',
      '--count=1',
      '--contains',
      sha,
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    ]);
    if (out.code !== 0 || out.timedOut) {
      return null;
    }
    return out.stdout.trim().length > 0;
  }

  /** Whether the branch still stands where it was created: its reflog has one entry (or its first and last are the same). */
  private async neverMoved(main: MainInfo, branch: string, tip: string): Promise<boolean> {
    const key = `${main.path}@${branch}@${tip}`;
    const kept = this.unmovedBy.get(key);
    if (kept !== undefined) {
      return kept;
    }
    const log = await this.git(main.path, [
      'reflog',
      'show',
      '--format=%H',
      `refs/heads/${branch}`,
    ]);
    const shas = log.code === 0 ? log.stdout.split('\n').filter(Boolean) : [];
    const unmoved = shas.length <= 1 || shas[0] === shas[shas.length - 1];
    this.unmovedBy.set(key, unmoved);
    return unmoved;
  }

  /** Merged (the tip is an ancestor of a target) or superseded (each commit has a copy in a target), kept per tip and targets. */
  private async mergeState(
    main: MainInfo,
    targets: Targets,
    entry: WorktreeEntry,
    tip: string,
  ): Promise<{ merged: boolean; superseded: boolean } | null> {
    // the worktree's own branch is not something it is merged into
    const own = entry.branch ? `refs/heads/${entry.branch}` : null;
    const into = targets.list.filter((target) => target.ref !== own && target.sha !== tip);
    const intoAll = targets.list.filter((target) => target.ref !== own);
    const key = `${tip}|${intoAll.map((target) => target.sha).join(',')}|${own ?? ''}`;
    const kept = this.judged.get(key);
    if (kept) {
      return kept;
    }
    if (!intoAll.length) {
      return null;
    }
    let merged = false;
    for (const target of intoAll) {
      const check = await this.git(main.path, ['merge-base', '--is-ancestor', tip, target.sha]);
      if (check.timedOut) {
        return null;
      }
      if (check.code === 0) {
        merged = true;
        break;
      }
    }
    let superseded = false;
    if (!merged) {
      for (const target of into) {
        if (await this.copiedIn(main, tip, target)) {
          superseded = true;
          break;
        }
      }
    }
    const result = { merged, superseded };
    this.judged.set(key, result);
    return result;
  }

  /** Whether every commit of the tip that the target lacks has a copy there: `git cherry` says so (the same patch). */
  private async copiedIn(main: MainInfo, tip: string, target: Target): Promise<boolean> {
    const cherry = await this.git(main.path, ['cherry', target.sha, tip], 20000);
    if (cherry.code !== 0 || cherry.timedOut) {
      return false;
    }
    const lines = cherry.stdout.split('\n').filter(Boolean);
    if (!lines.length || lines.length > MAX_CHERRY) {
      return false;
    }
    return !lines.some((line) => line.startsWith('+ '));
  }

  /** Clean or dirty. A timeout or failure keeps the last answer. */
  private async status(item: WorktreeFacts, timeoutMs = STATUS_MS): Promise<void> {
    const out = await this.git(
      item.path,
      ['status', '--porcelain', '--untracked-files=normal', '--ignored=matching'],
      timeoutMs,
    );
    if (out.code !== 0 || out.timedOut) {
      return;
    }
    const lines = out.stdout.split('\n').filter(Boolean);
    item.untracked = lines.filter((line) => line.startsWith('??')).length;
    item.modified = lines.filter((line) => !line.startsWith('??') && !line.startsWith('!!')).length;
    item.ignored = irreplaceableIgnored(lines);
    item.statusHead = item.head;
    item.statusAt = this.now();
    item.loaded = false;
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
    const targets = await this.targetsOf(main);
    const fresh = await this.cheap(entry, main, targets, {
      ...known,
      statusAt: null,
      loaded: false,
    });
    fresh.ignored = [];
    fresh.modified = null;
    fresh.untracked = null;
    fresh.statusAt = null;
    await this.status(fresh);
    this.items.set(fresh.path, fresh);
    this.onChange();
    return fresh;
  }
}
