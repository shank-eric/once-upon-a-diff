/*
 * How a chapter's files to mark viewed stand, and the progress line each step's box says.
 */
import { html } from '/assets/preact.mjs';
import { baseName, plural } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../../host/context.ts';
import type { StepProgress } from '../read-checks.ts';
import type { FileBlock } from '../../host/host.ts';

/** What the progress box says, and whether it is the complete one. */
export interface ProgressLine {
  complete: boolean;
  content: unknown;
}

/** A file name as a jump link. */
export const jump = (context: PanelContext, rel: string) =>
  html`<code data-rel=${rel} role="link" tabindex="0" title=${`Scroll to ${rel}`} onClick=${context.refs.jumpClick(rel, null)}>${baseName(rel)}</code>`;
const linkList = (context: PanelContext, rels: string[]) =>
  rels.map((rel, index) => html`${index > 0 && ', '}${jump(context, rel)}`);

/** How chapter `step`'s files to mark viewed stand: {due, viewed, unviewed, unknown, noToggle}. */
export function progressOf(
  context: PanelContext,
  step: number,
  blocks: Map<string, FileBlock>,
): StepProgress {
  const { page } = context;
  const { data } = context.story;
  const due = data.chapters[step - 1].files
    .filter((file) => {
      const status = context.fileStatus(file.rel, step);
      return status && status.kind === 'mark';
    })
    .map((file) => file.rel);
  const marks = due.map((rel) => ({ rel, viewed: page.isViewed(rel, blocks) }));
  return {
    due: due.length,
    viewed: marks.filter((mark) => mark.viewed === true).length,
    unviewed: marks.filter((mark) => mark.viewed === false).map((mark) => mark.rel),
    unknown: marks.filter((mark) => mark.viewed == null).map((mark) => mark.rel),
    noToggle:
      marks.length > 0 &&
      marks.every((mark) => mark.viewed === 'none' || mark.viewed == null) &&
      marks.some((mark) => mark.viewed === 'none'),
  };
}

const stillToGo = (left: number[], chapterName: (step: number) => string) =>
  left.length
    ? ` · ${left.map(chapterName).join(', ')} still ${left.length > 1 ? 'have' : 'has'} some to go`
    : '';

export function overviewProgress(context: PanelContext, all: StepProgress[]): ProgressLine {
  const { story } = context;
  const { data } = story;
  const writing = data.chapters.filter((chapter) => chapter.unwritten).length;
  const due = all.reduce((sum, progress) => sum + progress.due, 0);
  const viewed = all.reduce((sum, progress) => sum + progress.viewed, 0);
  const left = all
    .map((progress, index) => ({ progress, index }))
    .filter(({ progress }) => progress.viewed < progress.due)
    .map(({ index }) => index + 1);
  const complete = !!due && viewed === due && !writing;
  const stillWriting = writing ? ` · ${plural(writing, 'chapter')} still being written` : '';
  if (!due) {
    return { complete, content: writing ? html`<span>${stillWriting.slice(3)}</span>` : null };
  }
  if (viewed === due && writing) {
    return {
      complete,
      content: html`<b>${viewed} of ${due}</b> files marked viewed${stillWriting}`,
    };
  }
  if (viewed === due) {
    return {
      complete,
      content: html`<span class="ou-done">✓ All ${due} files marked viewed</span>`,
    };
  }
  const still = stillToGo(left, story.chapterName);
  return {
    complete,
    content: html`<b>${viewed} of ${due}</b> files marked viewed${still}${stillWriting}`,
  };
}

export function chapterProgress(
  context: PanelContext,
  progress: StepProgress | undefined,
): ProgressLine {
  if (!progress || !progress.due) {
    const waiting = context.chapter()?.unwritten;
    return {
      complete: false,
      content: waiting
        ? html`<span>Mark viewed unlocks when this chapter's story is written</span>`
        : html`<span>Nothing to mark viewed in this chapter</span>`,
    };
  }
  if (progress.viewed === progress.due) {
    return {
      complete: true,
      content: html`<span class="ou-done">✓ All ${progress.due} marked viewed</span>`,
    };
  }
  const toMark =
    progress.unviewed.length > 0 && html` · still to mark: ${linkList(context, progress.unviewed)}`;
  const notLoaded = progress.unknown.length > 0 && ` · ${progress.unknown.length} not loaded yet`;
  return {
    complete: false,
    content: html`<b>${progress.viewed} of ${progress.due}</b> marked viewed${toMark}${notLoaded}`,
  };
}
