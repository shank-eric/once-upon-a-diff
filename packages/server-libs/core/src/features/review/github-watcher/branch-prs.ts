import {
  branchKey,
  branchKeyPrefix,
  prKey,
  prKeyPrefix,
  repoKey,
} from '@once-upon-a-diff/terms/ids';
import { type BranchPr } from '../github-checks.ts';
import { PrChecks } from './pr-checks.ts';

export class BranchPrs extends PrChecks {
  /** The PR GitHub last said a branch has: null when it has none, undefined when it hasn't answered yet. */
  branchPr(repo: string, branch: string): BranchPr | null | undefined {
    return this.branches.get(branchKey(repo, branch))?.pr;
  }

  /** Asks GitHub which PR a branch has (and, for a merged one, whether `checkout`'s branch contains it), unless it was asked lately. Doesn't wait. */
  kickBranch(
    repo: string,
    branch: string,
    checkout: string,
    now: number,
    heads: string[] = [],
  ): void {
    const key = branchKey(repo, branch);
    const last = this.branches.get(key);
    if (this.branchAskIsCovered(key, { now, heads })) {
      return;
    }
    // the old answer stays until the new one arrives, and a failed ask keeps it
    const asked =
      last && now - last.at < this.cacheMs ? [...new Set([...last.heads, ...heads])] : heads;
    this.branches.set(key, {
      at: now,
      answeredAt: last?.answeredAt,
      pr: last?.pr,
      heads: asked,
      prHeads: last?.prHeads,
    });
    // Asks can overlap and finish in any order. An answer older than one that already landed is dropped. The newest ask
    // writes whole (its placeholder above covers what it asked, so an older one finishing first must not shrink that and
    // cause another ask). An older ask finishing while the newest is out keeps its PR when it found one, under the
    // placeholder's own time and heads, so that if the newest fails the good answer is still there. A "none" from it asked
    // fewer heads than the newest, so it says nothing for them.
    const seq = (this.branchSeq.get(key) ?? 0) + 1;
    this.branchSeq.set(key, seq);
    const job = this.checkBranch(repo, branch, checkout, asked)
      .then((pr) => this.landBranchAnswer({ key, seq, now, asked, pr }))
      .catch((error) => this.newestAskFailed(key, seq, error))
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  private branchAskIsCovered(
    key: string,
    { now, heads }: { now: number; heads: string[] },
  ): boolean {
    const last = this.branches.get(key);
    if (this.failures.has(key) && last && now - last.at < this.waitFor(key)) {
      return true;
    }
    // An answer is shared by every caller in its window, but a merged PR is only found for the heads the asker gave (or a
    // branch that has its commits), so a "none" asked without a story's head is not the answer for a caller that has one.
    return (
      !!last &&
      now - last.at < this.cacheMs &&
      (last.pr?.state === 'open' || heads.every((head) => last.heads.includes(head)))
    );
  }

  private landBranchAnswer(answer: {
    key: string;
    seq: number;
    now: number;
    asked: string[];
    pr: BranchPr | null;
  }): void {
    const { key, seq, now, asked, pr } = answer;
    if (seq < (this.branchAnswered.get(key) ?? 0)) {
      return;
    }
    if (seq === this.branchSeq.get(key)) {
      this.branches.set(key, { at: now, answeredAt: now, pr, heads: asked });
    } else if (pr) {
      const current = this.branches.get(key);
      this.branches.set(key, {
        at: now,
        answeredAt: now,
        heads: asked,
        ...current,
        pr,
        prHeads: asked,
        ...(current?.newestFailed ? { heads: asked, newestFailed: undefined } : {}),
      });
    } else {
      return;
    }
    this.branchAnswered.set(key, seq);
    this.failures.delete(key);
    this.loadedBranches.delete(key);
    this.kept.branches[key] = { at: now, pr };
    this.save(now);
  }

  /** An ask failed: the newest one counts against the branch, and an older ask's answer then only speaks for the heads that ask had. */
  protected newestAskFailed(key: string, seq: number, error: unknown): void {
    if (seq === this.branchSeq.get(key)) {
      this.failed(key, error);
    }
    const current = this.branches.get(key);
    if (seq === this.branchSeq.get(key) && current) {
      this.branches.set(
        key,
        current.prHeads
          ? { ...current, heads: current.prHeads, prHeads: undefined }
          : { ...current, newestFailed: true },
      );
    }
  }

  /** Whether the board follows anything in a repo: a branch or a PR of it was asked about, or one of its PRs is on a list. */
  protected followsRepo(repo: string): boolean {
    const branchPrefix = branchKeyPrefix(repo);
    const prPrefix = prKeyPrefix(repo);
    const lower = repoKey(repo);
    return (
      [...this.branches.keys()].some((key) => key.startsWith(branchPrefix)) ||
      [...this.known.keys(), ...this.checked.keys()].some((key) => key.startsWith(prPrefix)) ||
      !!this.asked?.list.some((pr) => repoKey(pr.repo) === lower)
    );
  }

  /** The branch a PR's last answer said it was on, when the ping named only the PR. */
  protected branchOfKnownPr(repo: string, number: number): string | null {
    return this.known.get(prKey(repo, number))?.info.branch ?? null;
  }

  /** Marks a branch's answer stale, and returns the numbers of the PRs on it (the branch's own answer's, and those listed for it). */
  protected markBranchStaleFor(repo: string, named: string): number[] {
    const numbers: number[] = [];
    const found = this.branches.get(branchKey(repo, named));
    if (found) {
      this.markBranchStale(branchKey(repo, named), found);
      if (found.pr) {
        numbers.push(found.pr.number);
      }
    }
    for (const [key, { info }] of this.known) {
      if (key.startsWith(prKeyPrefix(repo)) && info.branch === named) {
        numbers.push(info.number);
      }
    }
    return numbers;
  }

  /** A PR the branch check found, whose branch this ping didn't name. */
  protected markBranchesOfPrStale(repo: string, number: number): void {
    for (const [key, found] of this.branches) {
      if (key.startsWith(branchKeyPrefix(repo)) && found.pr?.number === number) {
        this.markBranchStale(key, found);
      }
    }
  }

  /** Marks a branch's answer stale. An ask already out started before what you did, so it counts as an older one and can't clear the mark. */
  protected markBranchStale(
    key: string,
    found: {
      at: number;
      answeredAt?: number;
      pr: BranchPr | null | undefined;
      heads: string[];
    },
  ): void {
    this.failures.delete(key);
    this.branches.set(key, { ...found, at: 0 });
    this.branchSeq.set(key, (this.branchSeq.get(key) ?? 0) + 1);
  }
}
