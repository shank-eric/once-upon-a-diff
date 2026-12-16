/*
 * One drafted comment's model, from the bridge's row and the page: how it shows, its state line and its buttons. draft-model.ts
 * sums them up.
 */
import { draftView, shownIn, type DraftShow } from './index.ts';
import {
  keyOf,
  reviewErrors,
  settling,
  type Button,
  type DraftStore,
  type Line,
  type Model,
} from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';
import type { DraftComment, DraftFix, DraftRow } from '@once-upon-a-diff/contracts/types';

/** What a comment's model is worked out from. */
export interface Deps {
  context: PanelContext;
  store: DraftStore;
  /** the drafts whose add is confirmed, for the model to hand to onSettle */
  settle: { step: number; index: number; key: string }[];
}

/** Does the comment name a file and a line to sit on? */
export const hasLine = (comment: DraftComment | undefined): comment is DraftComment =>
  !!comment && !!comment.path && Number(comment.line) > 0;

/** Is this line draft's comment on the page yet? Read only: it looks for its text in the file's comments. */
function commentOnPage(context: PanelContext, comment: DraftComment | undefined) {
  if (!hasLine(comment)) {
    return false;
  }
  const rel = context.refs.fileOf(comment.path);
  const block = rel && context.page.blockOf(rel);
  if (!block) {
    return false;
  }
  const texts = [
    ...block.el.querySelectorAll(
      '.comment-body, .js-comment-body, .markdown-body, [data-testid="markdown-body"]',
    ),
  ].map((el) => el.textContent);
  return shownIn(texts, comment.body);
}

const githubLinkOf = (url: string | null | undefined) => url || null;

/** The parts of a comment's model: its classes, whether it is hidden, its state line and its buttons. */
interface CommentParts {
  classes: string[];
  hidden: boolean;
  line: Line | null;
  buttons: Button[];
}

/** A comment that is dealt with (dismissed, posted or added): greyed, with `pending` while GitHub has it but this page doesn't show it. */
const dealtWith = (
  line: Line,
  { hidden = false, pending = false, buttons = [] as Button[] } = {},
): CommentParts => ({
  classes: ['ou-comment', 'ou-c-done', ...(pending ? ['ou-c-pending'] : [])],
  hidden,
  line,
  buttons,
});

/** Add to my review worked, but this page won't show the comment until it's reloaded. */
function addedLine(context: PanelContext, row: DraftRow, comment: DraftComment | undefined): Line {
  return {
    kind: 'added',
    path: comment ? comment.path : '',
    line: comment ? comment.line : '',
    rel: comment ? context.refs.fileOf(comment.path) : null,
    side: comment ? comment.side : undefined,
    link: row.added!.url || null, // GitHub may return no comment URL
    reload: !!context.opts.reloadPage,
  };
}

/** The parts of a comment draftView says is dealt with, or null for a draft that is still open. */
function dealtWithParts(
  { context }: Deps,
  show: DraftShow,
  row: DraftRow,
  comment: DraftComment | undefined,
): CommentParts | null {
  const { state } = context;
  switch (show) {
    case 'dismissed':
      return dealtWith(
        { kind: 'dismissed' },
        {
          hidden: !state.showDismissed,
          buttons: [{ action: 'restore', label: 'Restore', title: 'Bring this draft back' }],
        },
      );
    case 'fix':
      return dealtWith({ kind: 'fix', fix: row.fix as DraftFix }, { pending: true }); // draftView says 'fix' only with one
    case 'posted':
      return dealtWith(
        { kind: 'posted', link: githubLinkOf(row.url) },
        { hidden: !state.showPosted },
      );
    case 'pending':
      return dealtWith(
        { kind: 'pending', link: githubLinkOf(row.url) || githubLinkOf(row.added?.url) },
        { pending: true },
      );
    case 'added':
      return dealtWith(addedLine(context, row, comment), { pending: true });
    default:
      return null;
  }
}

/** What an open draft's state line says: why it can't be posted as it is, or null when nothing needs saying. */
function openLine(
  context: PanelContext,
  comment: DraftComment | undefined,
  step: number,
  index: number,
): Line | null {
  const { state } = context;
  if (comment && comment.unmapped) {
    return { kind: 'unmapped' };
  }
  if (context.reading.isStaleDraft(step, index)) {
    return { kind: 'stale' };
  }
  if (comment && comment.carried) {
    return { kind: 'carried' };
  }
  return state.n ? null : { kind: 'notposted' };
}

function openButtons(canReview: boolean, canFix: boolean): Button[] {
  const buttons: Button[] = [];
  if (canReview) {
    buttons.push({
      action: 'review',
      label: 'Add to my review',
      title:
        'Adds it to your pending review on GitHub. Only you can see it until you submit the review yourself.',
    });
  }
  if (canFix) {
    buttons.push({
      action: 'fix',
      label: 'Add to fix before push',
      title:
        'Makes it a fix-before-push note on its line, to send to the Claude session working the branch with the others',
    });
  }
  buttons.push({
    action: 'dismiss',
    label: 'Dismiss',
    title: "Not a comment you want: hide it, and don't suggest it again",
  });
  return buttons;
}

function openParts(
  context: PanelContext,
  row: DraftRow,
  comment: DraftComment | undefined,
  slot: { step: number; index: number; key: string },
): CommentParts {
  const { opts } = context;
  const { step, index, key } = slot;
  const onLine = hasLine(comment) && !comment.unmapped;
  const canFix = !!opts.fixes && onLine && context.fixes.canAdd();
  const canReview = context.canPostDrafts && onLine;
  const error = canFix || canReview ? reviewErrors.get(row.key || key) : undefined;
  const buttons = openButtons(canReview, canFix);
  return {
    classes: ['ou-comment'],
    hidden: false,
    line: error ? { kind: 'error', error } : openLine(context, comment, step, index),
    buttons,
  };
}

/** One comment's model: how it shows, what its state line says, which buttons it has. Returns what it shows, for the counts. */
export function modelComment(
  deps: Deps,
  row: DraftRow,
  comment: DraftComment | undefined,
  place: { step: number; index: number },
): { show: DraftShow; model: Model } {
  const { context, store, settle } = deps;
  const { step, index } = place;
  const { opts } = context;
  const key = keyOf(step, index);
  const view = draftView(row, {
    pageAt: context.pageLoadedAt,
    onPage: !!row.added && commentOnPage(context, comment),
  });
  if (view.settle && row.key && !settling.has(row.key) && opts.drafts) {
    settling.add(row.key);
    settle.push({ step, index, key: row.key });
  }
  const parts =
    dealtWithParts(deps, view.show, row, comment) ??
    openParts(context, row, comment, { step, index, key });
  return {
    show: view.show,
    model: {
      classes: parts.classes.join(' '),
      hidden: parts.hidden,
      line: parts.line,
      content: parts.line || store.models.get(key)?.content || null,
      buttons: parts.buttons,
    },
  };
}
