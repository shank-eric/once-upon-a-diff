/*
 * What the rest of the panel holds of the drafted comments' part (host/context.ts names it). It is the shape of what
 * createDrafts in draft-comments.ts returns, written out and importing no value, so the context and the part's modules are not an
 * import cycle.
 */
import type { Chapter, DraftAction } from '@once-upon-a-diff/contracts/types';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';

export interface Drafts {
  chapterCommentsView: (chapter: Chapter) => VNode | null;
  allCommentsView: () => VNode | null;
  refresh: (force: boolean) => Promise<void>;
  act: (step: number, index: number, action: DraftAction) => Promise<void>;
  render: () => void;
  /** The body is drawn again for a step: what the old comments' elements held is gone. */
  reset: () => void;
  reloadPage: () => void;
  copyScript: () => void;
  waitingOnPage: () => boolean;
  destroy: () => void;
}
