/*
 * What the rest of the panel holds of the drafted comments' part (host/context.ts names it). It is the shape of what
 * createDrafts in draft-comments.ts returns, written from the modules' types and importing no value, so the context and the
 * part's modules are not an import cycle.
 */
import type { DraftEvents } from './draft-events.ts';
import type { DraftModel } from './draft-model.ts';
import type { DraftViews } from './draft-views.ts';

export interface Drafts {
  chapterCommentsView: DraftViews['chapterCommentsView'];
  allCommentsView: DraftViews['allCommentsView'];
  refresh: DraftEvents['refresh'];
  act: DraftEvents['act'];
  render: DraftModel['render'];
  /** The body is drawn again for a step: what the old comments' elements held is gone. */
  reset: () => void;
  reloadPage: DraftEvents['reloadPage'];
  copyScript: DraftEvents['copyScript'];
  waitingOnPage: DraftModel['waitingOnPage'];
  destroy: () => void;
}
