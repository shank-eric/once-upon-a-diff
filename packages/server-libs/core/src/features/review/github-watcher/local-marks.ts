import type { MarkBy } from '@once-upon-a-diff/stories/review-record';
import { updateReviewRecord } from '../review-record.ts';
import { markStoryReviewed, storyHasState } from '../story-lists.ts';
import { PushLooks } from './push-looks.ts';

export class LocalMarks extends PushLooks {
  /** An approved story at that head has shipped: its approval is cleared and it is marked `delivered`, or `pr` for a squash merge. */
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
      markStoryReviewed(this.stories, id, { reason: why, headOid: head });
    }
  }
}
