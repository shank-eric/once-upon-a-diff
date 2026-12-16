/*
 * Reads the page's Viewed toggles into a snapshot of the step on screen (the viewed tracker draws from it).
 */
import { viewedEarlyCheck } from '../read-checks.ts';
import { progressOf } from './progress.ts';
import type { PanelContext } from '../../host/context.ts';
import type { StepProgress } from '../read-checks.ts';

export type Toggle = boolean | 'none' | null;

/** What the page's Viewed toggles said at the last look, for the step on screen. */
export interface Snapshot {
  step: number;
  /** each file of the step: its toggle */
  states: Map<string, Toggle>;
  /** the files of the step that are early: finished in a later chapter, or read in their last chapter already */
  early: Set<string>;
  /** every story file that is viewed early: the early box lists them on a chapter */
  earlyList: string[];
  /** each chapter's progress, null when the page has no Viewed toggles to read */
  progress: StepProgress[] | null;
  /** what the step list shows: the progress, or the last there was while the page has no toggles, until the body is drawn again */
  rows: StepProgress[] | null;
}

function readProgress(
  context: PanelContext,
  step: number,
  blocks: ReturnType<PanelContext['page']['blocksByPath']>,
): StepProgress[] | null {
  if (!context.body.ready()) {
    return null;
  }
  const all = context.story.data.chapters.map((chapter, index) =>
    progressOf(context, index + 1, blocks),
  );
  const noToggles =
    all.some((each) => each.noToggle) && !all.some((each) => each.viewed || each.unviewed.length);
  if (noToggles) {
    return null;
  }
  context.reading.noteProgress(all);
  if (step > 0) {
    const mine = all[step - 1];
    // ticking the last of a chapter's files counts as reading it (only a change seen here, not a chapter already complete on load)
    context.reading.noteComplete(step, !!(mine && mine.due && mine.viewed === mine.due));
  }
  return all;
}

/**
 * Reads the page's Viewed toggles, and tells the reading part what they say. `fresh` is a step change, which draws anyway: the
 * body is drawn again, so the step list starts blank until there are toggles to read.
 */
export function readSnapshot(
  context: PanelContext,
  fresh: boolean,
  previous: Snapshot | null,
): Snapshot {
  const { story, state, page } = context;
  const { data } = story;
  const blocks = page.blocksByPath();
  // viewed too early: a file whose last chapter is still to come (it comes back later, or it's only a later chapter's), never one already finished,
  // one they've read in its last chapter (a review done earlier, or before read tracking), or any on a "Since you read it" step
  const step = state.n;
  const earlyFor = viewedEarlyCheck({
    chapters: data.chapters,
    finishedIn: story.finishedIn,
    readInfo: context.reading.info,
    step,
  });
  const states = new Map<string, Toggle>(
    [...context.inChapter()].map((rel) => [rel, page.isViewed(rel, blocks)]),
  );
  const early = new Set([...states.keys()].filter((rel) => earlyFor(rel)));
  const earlyList = step
    ? story.allRels.filter((rel) => earlyFor(rel) && page.isViewed(rel, blocks) === true)
    : [];
  const progress = readProgress(context, step, blocks);
  const rows = progress ?? (fresh ? null : (previous?.rows ?? null));
  return { step, states, early, earlyList, progress, rows };
}
