/*
 * What the viewed tracker draws from its snapshot: a file's mark, a step's progress on the step list, and the progress and early
 * boxes under the story's first heading.
 */
import { html } from '/assets/preact.mjs';
import { baseName } from '@once-upon-a-diff/terms/text';
import { chapterProgress, jump, overviewProgress } from './viewed-progress.ts';
import type { ProgressLine } from './viewed-progress.ts';
import type { Snapshot } from './viewed-snapshot.ts';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { PanelContext } from '../host/context.ts';

/** A file's mark in the file list: its text, whether it is early, and the hover. Null before the first look. */
export function fileMark(
  context: PanelContext,
  snapshot: Snapshot | null,
  rel: string,
  tagged: boolean,
) {
  const { story } = context;
  if (!snapshot) {
    return null;
  }
  const viewed = snapshot.states.get(rel) ?? null;
  const early = viewed === true && snapshot.early.has(rel);
  let text = '';
  if (viewed === true && early) {
    text = '⚠ viewed early';
  } else if (viewed === true && !tagged) {
    text = '✓ viewed'; // a file with a "Viewed ✓" button says it there
  }
  const title = early
    ? `Marked viewed, but ${story.chapterName(story.finishedIn[rel])} covers more of it. You may want to unmark it until then.`
    : '';
  return { text, early, title };
}

/** A chapter's progress on the step list: its text, whether it is complete, the hover. Null when it has none to show. */
export function stepProgress(snapshot: Snapshot | null, step: number) {
  const progress = snapshot?.rows?.[step - 1];
  if (!progress || !progress.due || progress.noToggle) {
    return null;
  }
  const complete = progress.viewed === progress.due;
  return {
    text: complete ? '✓' : `${progress.viewed}/${progress.due}`,
    done: complete,
    title: complete
      ? 'Every file to mark viewed here is ticked'
      : `${progress.viewed} of ${progress.due} marked viewed`,
  };
}

/** The progress box and the early box that sit under the story's first heading. */
export function boxes(context: PanelContext, snap: Snapshot | null): VNode[] {
  const { story } = context;
  let progress: ProgressLine = { complete: false, content: null };
  if (snap?.progress) {
    progress =
      snap.step === 0
        ? overviewProgress(context, snap.progress)
        : chapterProgress(context, snap.progress[snap.step - 1]);
  }
  const early = snap && snap.step ? snap.earlyList : [];
  const inChapter = snap && snap.step ? context.inChapter() : new Set<string>();
  const lines = early.map((rel) => {
    const owner = story.chapterName(story.finishedIn[rel]);
    if (inChapter.has(rel)) {
      return html`<p>⚠ ${jump(context, rel)} is marked viewed, but ${owner} covers more of it. You may want to unmark it until then.</p>`;
    }
    return html`<p>⚠ <code>${baseName(rel)}</code> is marked viewed early: it belongs to ${owner}. You may want to unmark it until then.</p>`;
  });
  return [
    html`<div class=${progress.complete ? 'ou-progress ou-complete' : 'ou-progress'} aria-live="polite">${progress.content}</div>`,
    html`<div class="ou-early-box" role="status">${lines}</div>`,
  ];
}
