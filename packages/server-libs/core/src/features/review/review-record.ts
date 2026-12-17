// All writers go through updateReviewRecord: one read-modify-write under review.json's lock, so a CLI and a bridge write don't clash.
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { stateFile } from '@once-upon-a-diff/foundation/settings';
import {
  REVIEW_FILE,
  readReviewRecord,
  type ReviewRecord,
} from '@once-upon-a-diff/stories/review-record';
import type { StoryStore } from '@once-upon-a-diff/stories/store';

export function updateReviewRecord<R>(
  stories: StoryStore,
  key: string,
  change: (record: ReviewRecord) => R,
): R {
  return withLock(stateFile(stories.home, key, REVIEW_FILE), () => {
    const before = readReviewRecord(stories, key);
    const record: ReviewRecord = structuredClone(before ?? {});
    const result = change(record);
    const after = record.mark || record.approval ? record : null;
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      stories.writeState(key, REVIEW_FILE, after);
    }
    return result;
  });
}
