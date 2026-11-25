import { branchKey } from '@once-upon-a-diff/terms/ids';
import { FULL_SHA_RE } from '@once-upon-a-diff/terms/patterns';
import { runGitAsync } from '@once-upon-a-diff/adapters/git';
import { readApproval, stillAt } from '@once-upon-a-diff/stories/story-state';
import type { MarkBy } from '@once-upon-a-diff/stories/review-record';
import { clearApproval } from '../approve.ts';
import { carryRebasedApproval } from '../carry-approval.ts';
import { lapseChangesOf } from '../lapse-changes.ts';
import { updateReviewRecord } from '../review-record.ts';
import { inDefaultBranch } from '../default-branch.ts';
import { type BranchPr } from '../github-checks.ts';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { markStoryReviewed, storyHasState, type LocalEntry } from '../story-lists.ts';
import { BranchPrs } from './branch-prs.ts';

/** A merged PR whose last commit is the head, or has the head among its commits (GitHub added one since): it shipped that head. */
const mergedWith = (pr: BranchPr, head: string): boolean =>
  pr.state === 'merged' && (pr.head_oid === head || !!pr.shipped?.includes(head));

export class LocalStories extends BranchPrs {
  /**
   * Marks the local stories done that are: the branch has a PR on GitHub, open or merged (`pr`), or the story's head is
   * already in the default branch (`delivered`). Asked a few minutes apart per story, never waits, and leaves a story
   * with a mark or an unmark in its review record as it is. The default branch is the checkout's last fetch of
   * origin, which the bridge never refreshes, so `delivered` can lag a fetch. A squash merge shows as a merged PR.
   */
  kickLocal(list: LocalEntry[], now: number): void {
    for (const entry of list) {
      this.kickLocalStory(entry, now);
    }
  }

  protected kickLocalStory(entry: LocalEntry, now: number): void {
    const { story } = entry;
    if (entry.approval) {
      this.checkApproval(entry, now);
    }
    // a story you marked or unmarked by hand is left alone, but an approved one still gets the delivered check: pushing
    // it (Push on its page) is what ships it, and its card should clear then
    if (entry.marked && !entry.approval) {
      return;
    }
    const onFeature = story.repo && isFeatureBranch(story.branch);
    if (onFeature && entry.repo_path && this.markedByPr(entry, entry.repo_path, now)) {
      return;
    }
    this.kickDelivered(entry, now, !!onFeature);
  }

  /**
   * Asks about the story's branch's PR and marks the story from it: a PR, open or merged, is done; for an approved story a
   * squash merge leaves the approved head in no branch of the default one, so the merged PR is what shows it shipped (the PR's
   * last commit is the approved head, or the approved head is among its commits: GitHub added one since). An open PR leaves
   * the approval for the card to follow the PR. True when the story was marked.
   */
  protected markedByPr(entry: LocalEntry, checkout: string, now: number): boolean {
    const { story, approval } = entry;
    const [repo, branch] = [story.repo as string, story.branch as string];
    this.kickBranch(
      repo,
      branch,
      checkout,
      now,
      [entry.head_oid, approval?.head_oid].filter((oid): oid is string => !!oid),
    );
    // a loaded answer (from before this start) is shown, not acted on: marks are permanent
    const found = this.loadedBranches.has(branchKey(repo, branch))
      ? undefined
      : this.branchPr(repo, branch);
    if (!found) {
      return false;
    }
    if (!approval) {
      this.markLocal(story.id, 'pr', entry.head_oid);
      return true;
    }
    if (!mergedWith(found, approval.head_oid)) {
      return false;
    }
    this.markDelivered(story.id, approval.head_oid, 'pr');
    return true;
  }

  /** Whether an ask for this key was made lately; when it was not, records it (so the next one is). */
  protected askedLately(key: string, now: number): boolean {
    const last = this.delivered.get(key);
    if (last !== undefined && now - last < this.cacheMs) {
      return true;
    }
    this.delivered.set(key, now);
    return false;
  }

  /** Asks whether the story's head is in the default branch, which marks it done. `onFeature` stories take the base as it is. */
  protected kickDelivered(entry: LocalEntry, now: number, onFeature: boolean): void {
    const { repo_path: checkout, head_oid: head, base_oid: baseOid } = entry;
    const hasNewHead = !!checkout && !!head && head !== baseOid && FULL_SHA_RE.test(head);
    if (!hasNewHead || this.askedLately(`${entry.story.id}@${head}`, now)) {
      return;
    }
    const base = baseOid && FULL_SHA_RE.test(baseOid) ? baseOid : null;
    const job = inDefaultBranch(checkout, head, { rewrittenFrom: onFeature ? null : base })
      .then((yes) => {
        if (yes) {
          this.markDelivered(entry.story.id, head);
        }
      })
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  /**
   * An approved story whose branch has moved on is not approved any more: a cached `git rev-parse` of the ref the story
   * follows, and when it names another commit, the approval (and the reviewed mark approving wrote) is cleared. A ref git
   * can't resolve (repo gone, branch deleted) leaves it alone.
   */
  protected checkApproval(entry: LocalEntry, now: number): void {
    const { approval, repo_path: checkout, head_ref: ref } = entry;
    if (!approval || !checkout || !ref) {
      return;
    }
    const key = `approval:${entry.story.id}@${approval.head_oid}`;
    if (this.askedLately(key, now)) {
      return;
    }
    const job = runGitAsync(checkout, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      timeout: 10000,
    })
      .then(({ code, stdout }) => {
        const tip = stdout.trim();
        const current = readApproval(this.stories, entry.story.id);
        const stillApproved = stillAt(current, approval);
        if (code === 0 && tip && stillApproved && tip !== approval.head_oid) {
          // a moved tip is looked at again on the next poll until it is carried or lapsed
          this.delivered.delete(key);
          if (!carryRebasedApproval(this.stories, entry, tip, now)) {
            const lapse = lapseChangesOf(this.stories, entry, current, tip, now);
            clearApproval(this.stories, entry.story.id, { lapsed: true, lapse });
          }
          this.onWrite?.();
        }
      })
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  /** Forgets when a story's heads were last looked for in the default branch, so the next kickLocal looks again (after a push). */
  forget(id: string): void {
    for (const key of this.delivered.keys()) {
      if (key.startsWith(`${id}@`) || key.startsWith(`approval:${id}@`)) {
        this.delivered.delete(key);
      }
    }
  }

  /**
   * A local story whose head is in the default branch is done. One approved at that head has shipped, so its approval
   * ends too (the approval cleared, which takes it out of Ready to ship) and its mark becomes `delivered`, or `pr` when a
   * merged PR is what showed it (a squash merge).
   */
  protected markDelivered(id: string, head: string, why: MarkBy = 'delivered'): void {
    const shipped = updateReviewRecord(this.stories, id, (record) => {
      if (record.approval?.head_oid !== head) {
        return false;
      }
      delete record.approval;
      record.mark = { at: new Date().toISOString(), by: why, head_oid: head };
      return true;
    });
    if (!shipped) {
      this.markLocal(id, why, head);
    }
    this.onWrite?.();
  }

  /** Writes a local story's done mark unless a hand mark or unmark got there first. */
  protected markLocal(id: string, why: MarkBy, head: string | null): void {
    if (!storyHasState(this.stories, id)) {
      markStoryReviewed(this.stories, id, true, why, head);
    }
  }
}
