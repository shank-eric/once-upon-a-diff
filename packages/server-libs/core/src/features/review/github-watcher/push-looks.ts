import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';
import { lookForPush, type PushStory } from '../approve-on-push.ts';
import { STORY_DAYS, isLocalStory } from '../story-lists.ts';
import { BranchPrs } from './branch-prs.ts';

/** The least time between two looks at one story's branch on origin. */
const PUSH_LOOK_GAP_MS = 5000;

export class PushLooks extends BranchPrs {
  /** when each story's branch was last looked at on origin for a push */
  protected pushLooked = new Map<string, number>();

  /**
   * Looks at the story's branch on origin (the local ref) for a push, in the background, a few seconds apart: a push of the
   * story's head approves it (approve-on-push.ts). The board's build and the bridge's timer (`kickPushes`) both come here,
   * and a branch with an open PR is left to the PR's story (`canBePushed`).
   */
  protected kickPush(story: PushStory & { repo: string | null }, now: number): void {
    if (!this.canBePushed(story)) {
      return;
    }
    const last = this.pushLooked.get(story.id);
    if (last !== undefined && now - last < PUSH_LOOK_GAP_MS) {
      return;
    }
    this.pushLooked.set(story.id, now);
    const { home } = this.stories;
    const deps = { home, stories: this.stories, inbox: new Inbox(home) };
    const job = this.forked(() => lookForPush(deps, story.id, { story }))
      .then((approved) => {
        if (approved) {
          this.onWrite?.();
        }
      })
      .catch(() => undefined)
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  /** The story has a mark and no approval that counts: nothing a push could still decide. */
  protected markedOnly(id: string): boolean {
    return (
      readReviewRecord(this.stories, id)?.mark !== undefined && !readApproval(this.stories, id)
    );
  }

  /** A story with a checkout on a feature branch that has no open PR (a push to that is the PR's story's, not an approval). */
  protected canBePushed(story: {
    repo: string | null;
    branch: string | null;
    repo_path: string | null;
  }): boolean {
    const { repo, branch } = story;
    if (!story.repo_path || !isFeatureBranch(branch)) {
      return false;
    }
    return !repo || this.branchPr(repo, branch)?.state !== 'open';
  }

  /** The bridge's timer: every local story with a checkout, with no board build needed (kickLocalStory only runs inside one). */
  kickPushes(now: number): void {
    const cutoff = now - STORY_DAYS * DAY_MS;
    for (const story of this.stories.list()) {
      const built = Number(story.version);
      if (isLocalStory(story) && built >= cutoff && !this.markedOnly(story.id)) {
        this.kickPush(story, now);
      }
    }
  }
}
