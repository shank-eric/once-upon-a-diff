import type { WorktreeEntry } from '@once-upon-a-diff/adapters/git';
import { irreplaceableIgnored } from './worktree-parse.ts';
import { splitStoryFolders } from './worktree-stories.ts';
import type { WorktreeFacts } from './worktree-facts.ts';
import {
  STATUS_MS,
  birthOf,
  commitMs,
  keptOutcome,
  refOf,
  savedFacts,
  unpushedCount,
} from './scan-util.ts';
import type { RepoTargets } from './scan-targets.ts';
import type { GitCall, MainInfo, Targets } from './scan-types.ts';

export class WorktreeReader {
  /** whether a branch has never moved, by branch and tip */
  private unmovedBy = new Map<string, boolean>();

  private git: GitCall;

  private targets: RepoTargets;

  private now: () => number;

  constructor(git: GitCall, targets: RepoTargets, now: () => number) {
    this.git = git;
    this.targets = targets;
    this.now = now;
  }

  trim(): void {
    if (this.unmovedBy.size > 2000) {
      this.unmovedBy.clear();
    }
  }

  async cheap(
    entry: WorktreeEntry,
    main: MainInfo,
    targets: Targets,
    before: WorktreeFacts | undefined,
  ): Promise<WorktreeFacts> {
    const dir = entry.path;
    const ref = refOf(entry);
    const [date, unpushed] = await Promise.all([
      this.git(dir, ['log', '-1', '--format=%ct', 'HEAD']),
      this.git(dir, ['rev-list', '--count', ref, '--not', '--remotes', '--']),
    ]);
    const tip = entry.head;
    const outcome =
      (tip ? await this.targets.mergeState(main, targets, entry, tip) : null) ??
      keptOutcome(before, tip);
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
      lastCommitMs: commitMs(date),
      created: birthOf(dir),
      unmoved: entry.branch && tip ? await this.neverMoved(main, entry.branch, tip) : false,
      ...savedFacts(before),
      unpushed: unpushedCount(unpushed),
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

  /** Clean or dirty. A timeout or failure keeps the last answer. */
  async status(item: WorktreeFacts, timeoutMs = STATUS_MS): Promise<void> {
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
    const split = splitStoryFolders(item.path, lines);
    item.ignored = [...irreplaceableIgnored(split.lines), ...split.others].sort();
    item.stories = split.stories;
    item.statusHead = item.head;
    item.statusAt = this.now();
    item.loaded = false;
  }
}
