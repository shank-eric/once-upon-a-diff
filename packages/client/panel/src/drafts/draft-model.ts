/*
 * What render() works out for the drafted comments: each comment's model (how it shows, its state line, its buttons) from the
 * bridge's rows and the page, and the counts, summary and toggles that sum them up. draft-views.ts draws what this stored in
 * the draft store. A draft whose add is confirmed is handed to onSettle, which asks the bridge to drop its mark.
 */
import { draftView, shownIn, type DraftShow } from './drafts.ts';
import { scriptDrafts } from './review-script.ts';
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
import type { Chapter, DraftComment, DraftFix, DraftRow } from '@once-upon-a-diff/contracts/types';

export function createDraftModel(
  context: PanelContext,
  store: DraftStore,
  onSettle: (step: number, index: number, key: string) => void,
) {
  const { story, state, opts, shell } = context;
  const { data } = story;

  /** The PR's line drafts still to post, for Copy as gh script: null where there's no PR or gh hasn't been asked yet. */
  function scriptable() {
    const onPr = context.canPostDrafts && data.kind !== 'local' && data.pr.repo && data.pr.number;
    if (!onPr || !opts.drafts || !store.answered || store.loadError) {
      return null; // without gh's posted state, the script could post one twice
    }
    return scriptDrafts(data.chapters, store.rows);
  }

  // ---------- Copy

  /** Does the comment name a file and a line to sit on? */
  const hasLine = (comment: DraftComment | undefined): comment is DraftComment =>
    !!comment && !!comment.path && Number(comment.line) > 0;

  /** Is this line draft's comment on the page yet? Read only: it looks for its text in the file's comments. */
  function commentOnPage(comment: DraftComment | undefined) {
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

  /** A draft added to the review shows as pending as soon as its comment turns up on the page. */
  const waitingOnPage = () =>
    !!state.n && store.rows.some((row) => row.chapter === state.n && row.added);

  // ---------- what render() works out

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

  /** The parts of a comment draftView says is dealt with, or null for a draft that is still open. */
  function dealtWithParts(
    show: DraftShow,
    row: DraftRow,
    comment: DraftComment | undefined,
  ): CommentParts | null {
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
        // Add to my review worked, but this page won't show the comment until it's reloaded
        return dealtWith(
          {
            kind: 'added',
            path: comment ? comment.path : '',
            line: comment ? comment.line : '',
            rel: comment ? context.refs.fileOf(comment.path) : null,
            side: comment ? comment.side : undefined,
            link: row.added!.url || null, // GitHub may return no comment URL
            reload: !!opts.reloadPage,
          },
          { pending: true },
        );
      default:
        return null;
    }
  }

  /** What an open draft's state line says: why it can't be posted as it is, or null when nothing needs saying. */
  function openLine(comment: DraftComment | undefined, step: number, index: number): Line | null {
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

  /** The parts of a draft that is still open: its state line, and Dismiss, Add to fix before push and Add to my review. */
  function openParts(
    row: DraftRow,
    key: string,
    comment: DraftComment | undefined,
    step: number,
    index: number,
  ): CommentParts {
    const onLine = hasLine(comment) && !comment.unmapped;
    const canFix = !!opts.fixes && onLine && context.fixes.canAdd();
    const canReview = context.canPostDrafts && onLine;
    const error = canFix || canReview ? reviewErrors.get(row.key || key) : undefined;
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
    return {
      classes: ['ou-comment'],
      hidden: false,
      line: error ? { kind: 'error', error } : openLine(comment, step, index),
      buttons,
    };
  }

  /** One comment's model: how it shows, what its state line says, which buttons it has. Returns what it shows, for the counts. */
  function modelComment(
    row: DraftRow,
    comment: DraftComment | undefined,
    step: number,
    index: number,
    settle: { step: number; index: number; key: string }[],
  ): { show: DraftShow; model: Model } {
    const key = keyOf(step, index);
    const view = draftView(row, {
      pageAt: context.pageLoadedAt,
      onPage: !!row.added && commentOnPage(comment),
    });
    if (view.settle && row.key && !settling.has(row.key) && opts.drafts) {
      settling.add(row.key);
      settle.push({ step, index, key: row.key });
    }
    const parts =
      dealtWithParts(view.show, row, comment) ?? openParts(row, key, comment, step, index);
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

  /** Works out every comment on screen (and the counts and toggles), and draws them. */
  function render() {
    if (!store.alive) {
      return; // a late answer after the panel was closed
    }
    const overview = !state.n; // the Overview lists every chapter's drafts
    const chapters = overview
      ? data.chapters.map((chapter, i) => ({ step: i + 1, chapter }))
      : [{ step: state.n, chapter: context.chapter() as Chapter }];
    const comments = chapters.flatMap(({ step, chapter }) =>
      ((chapter && chapter.comments) || []).map((comment, index) => ({ step, index, comment })),
    );
    if (!comments.length) {
      return;
    }
    const shown = store.rows.filter((row) => {
      if (overview) {
        const chapter = data.chapters[row.chapter - 1];
        return chapter && (chapter.comments || [])[row.index];
      }
      return row.chapter === state.n;
    });
    const byKey = new Map(shown.map((row) => [keyOf(row.chapter, row.index), row]));
    const counts = { posted: 0, pending: 0, dismissed: 0, fix: 0 };
    const settle: { step: number; index: number; key: string }[] = [];
    const next = new Map<string, Model>();
    for (const { step, index, comment } of comments) {
      const row: DraftRow =
        byKey.get(keyOf(step, index)) || ({ status: 'draft', dismissed: false } as DraftRow);
      if (row.key && !store.drawnKeys.has(comment)) {
        store.drawnKeys.set(comment, row.key);
      }
      const { show, model } = modelComment(row, comment, step, index, settle);
      next.set(keyOf(step, index), model);
      if (show === 'added') {
        counts.pending++;
      } else if (show in counts) {
        counts[show as keyof typeof counts]++;
      }
    }
    const { posted, pending, dismissed, fix: fixed } = counts;
    const left = shown.length
      ? shown.length - posted - pending - dismissed - fixed
      : comments.length;
    const parts = [
      `${left} to post`,
      fixed && `${fixed} in fix before push`,
      posted && `${posted} posted`,
      pending && `${pending} pending`,
      dismissed && `${dismissed} dismissed`,
    ].filter(Boolean);
    const forScript = overview ? scriptable() : null;
    store.models = next;
    store.adding = new Set(); // the buttons are drawn afresh
    store.copied.delete('script'); // and so is the toggle row
    store.summary = shown.length ? `(${parts.join(' · ')})` : '';
    store.toggles = {
      script: forScript && forScript.comments.length > 0 ? forScript.comments.length : null,
      posted,
      dismissed,
      loadError: store.loadError,
    };
    shell.redraw();
    for (const due of settle) {
      onSettle(due.step, due.index, due.key);
    }
  }

  return { render, scriptable, waitingOnPage, hasLine };
}

export type DraftModel = ReturnType<typeof createDraftModel>;
