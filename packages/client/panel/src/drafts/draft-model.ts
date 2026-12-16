/*
 * What render() works out for the drafted comments: each comment's model (how it shows, its state line, its buttons) from the
 * bridge's rows and the page, and the counts, summary and toggles that sum them up. draft-views.ts draws what this stored in
 * the draft store. A draft whose add is confirmed is handed to onSettle, which asks the bridge to drop its mark.
 */
import { scriptDrafts } from './review-script.ts';
import { hasLine, modelComment, type Deps } from './draft-comment-model.ts';
import { keyOf, type DraftStore, type Model } from './draft-store.ts';
import type { PanelContext } from '../host/context.ts';
import type { Chapter, DraftComment, DraftRow } from '@once-upon-a-diff/contracts/types';

type Counts = { posted: number; pending: number; dismissed: number; fix: number };

/** The tally in the comments' heading: what is left to post, then what is dealt with, each when there is any. */
function summaryParts(counts: Counts, shownCount: number, commentCount: number) {
  const { posted, pending, dismissed, fix: fixed } = counts;
  const left = shownCount ? shownCount - posted - pending - dismissed - fixed : commentCount;
  return [
    `${left} to post`,
    fixed && `${fixed} in fix before push`,
    posted && `${posted} posted`,
    pending && `${pending} pending`,
    dismissed && `${dismissed} dismissed`,
  ].filter(Boolean);
}

type Settle = { step: number; index: number; key: string }[];
type OnScreen = { step: number; index: number; comment: DraftComment }[];

function commentsOnScreen(context: PanelContext, overview: boolean): OnScreen {
  const { state, story } = context;
  const chapters = overview
    ? story.data.chapters.map((chapter, i) => ({ step: i + 1, chapter }))
    : [{ step: state.n, chapter: context.chapter() as Chapter }];
  return chapters.flatMap(({ step, chapter }) =>
    ((chapter && chapter.comments) || []).map((comment, index) => ({ step, index, comment })),
  );
}

function rowsShown(context: PanelContext, store: DraftStore, overview: boolean): DraftRow[] {
  const { state, story } = context;
  return store.rows.filter((row) => {
    if (overview) {
      const chapter = story.data.chapters[row.chapter - 1];
      return chapter && (chapter.comments || [])[row.index];
    }
    return row.chapter === state.n;
  });
}

const countShow = (counts: Counts, show: string) => {
  if (show === 'added') {
    counts.pending++;
  } else if (show in counts) {
    counts[show as keyof Counts]++;
  }
};

function modelAll(
  deps: Deps,
  comments: OnScreen,
  shown: DraftRow[],
): { next: Map<string, Model>; counts: Counts } {
  const { store } = deps;
  const byKey = new Map(shown.map((row) => [keyOf(row.chapter, row.index), row]));
  const counts: Counts = { posted: 0, pending: 0, dismissed: 0, fix: 0 };
  const next = new Map<string, Model>();
  for (const { step, index, comment } of comments) {
    const row: DraftRow =
      byKey.get(keyOf(step, index)) || ({ status: 'draft', dismissed: false } as DraftRow);
    if (row.key && !store.drawnKeys.has(comment)) {
      store.drawnKeys.set(comment, row.key);
    }
    const { show, model } = modelComment(deps, row, comment, { step, index });
    next.set(keyOf(step, index), model);
    countShow(counts, show);
  }
  return { next, counts };
}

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

  /** A draft added to the review shows as pending as soon as its comment turns up on the page. */
  const waitingOnPage = () =>
    !!state.n && store.rows.some((row) => row.chapter === state.n && row.added);

  /** Works out every comment on screen (and the counts and toggles), and draws them. */
  function render() {
    if (!store.alive) {
      return; // a late answer after the panel was closed
    }
    const overview = !state.n; // the Overview lists every chapter's drafts
    const comments = commentsOnScreen(context, overview);
    if (!comments.length) {
      return;
    }
    const shown = rowsShown(context, store, overview);
    const settle: Settle = [];
    const { next, counts } = modelAll({ context, store, settle }, comments, shown);
    const { posted, dismissed } = counts;
    const parts = summaryParts(counts, shown.length, comments.length);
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
