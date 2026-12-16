import type { WorktreeEntry } from '@once-upon-a-diff/adapters/git';
import { defaultBranchOfAsync } from '@once-upon-a-diff/adapters/git';
import { MAX_CHERRY, branchOfRef } from './scan-util.ts';
import type { GitCall, MainInfo, Target, Targets } from './scan-types.ts';

export class RepoTargets {
  /** merged and superseded answers, by tip and targets */
  private judged = new Map<string, { merged: boolean; superseded: boolean }>();

  private git: GitCall;

  constructor(git: GitCall) {
    this.git = git;
  }

  trim(): void {
    if (this.judged.size > 2000) {
      this.judged.clear();
    }
  }

  /**
   * What the repo's work is merged into (see Targets). The default branch is origin/HEAD's, else init.defaultBranch, else
   * main or master, whichever has a ref.
   */
  async targetsOf(main: MainInfo): Promise<Targets> {
    const name = await defaultBranchOfAsync(main.path, (cwd, args) => this.git(cwd, args));
    const list = name ? await this.lookupTargets(main, [name]) : [];
    const defaultBranch = list.length ? branchOfRef(list[0].ref) : null;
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

  /** Merged (the tip is an ancestor of a target) or superseded (each commit has a copy in a target), kept per tip and targets. */
  async mergeState(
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
    const merged = await this.mergedInto(main, tip, intoAll);
    if (merged === null) {
      return null;
    }
    const superseded = !merged && (await this.isSupersededBy(main, tip, into));
    const result = { merged, superseded };
    this.judged.set(key, result);
    return result;
  }

  /** Whether the tip is an ancestor of one of the targets (null: a check timed out). */
  private async mergedInto(
    main: MainInfo,
    tip: string,
    targets: Target[],
  ): Promise<boolean | null> {
    for (const target of targets) {
      const check = await this.git(main.path, ['merge-base', '--is-ancestor', tip, target.sha]);
      if (check.timedOut) {
        return null;
      }
      if (check.code === 0) {
        return true;
      }
    }
    return false;
  }

  private async isSupersededBy(main: MainInfo, tip: string, targets: Target[]): Promise<boolean> {
    for (const target of targets) {
      if (await this.copiedIn(main, tip, target)) {
        return true;
      }
    }
    return false;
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
}
