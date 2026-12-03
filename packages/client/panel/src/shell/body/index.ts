/*
 * The panel's body for the step on screen: what's being changed, the step
 * list, then the Overview or a chapter, with its drafted comments, its fix
 * before push notes, its files and its questions (a local story's chapter also its screens, shots/). render() works out what the
 * step says (the story's text, the drafted comments) and view() draws it, with the step list and the file list
 * from the parts' live data. One click handler serves what the parts that still write strings put in it (the drafts, the fixes).
 */
import { Fragment, html } from '/assets/preact.mjs';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import { chapterPieces, overviewPieces } from './pieces.ts';
import type { Pieces } from './pieces.ts';
import { stepList } from './steps.ts';
import { PartsStrip } from '@once-upon-a-diff/ui-kit/components/parts-strip';
import type { PanelContext } from '../../host/context.ts';
import type { Chapter } from '@once-upon-a-diff/contracts/types';

export function createBody(context: PanelContext) {
  const { story, shell } = context;
  const { data } = story;
  const { $ } = shell;
  const files = context.fileList;
  let pieces: Pieces | null = null;
  let renderId = 0;

  /** The story's text and the drafted comments are strings: the nodes they make are given the parts' own behavior (markup.ts). */
  const nodes = (markupText: unknown) => context.markup.nodes(markupText);

  /** The story's nodes, with the viewed tracker's progress and early boxes under the first heading (or first, with none). */
  function withBoxes(storyNodes: (VNode | string)[]) {
    const boxes = context.viewed.boxes();
    const head = storyNodes.findIndex(
      (node) => typeof node !== 'string' && /^h[1-4]$/.test(String(node.type)),
    );
    if (head < 0) {
      return [...boxes, ...storyNodes];
    }
    return [...storyNodes.slice(0, head + 1), ...boxes, ...storyNodes.slice(head + 1)];
  }

  /** The body's content, drawn from what render() worked out and the parts' live data (null until there is a step to show). */
  function view(): VNode | null {
    if (!pieces) {
      return null;
    }
    const { step, entries } = pieces;
    const items = (entries as { rel: string }[]).map((file) => files.fileItem(file, step));
    return html`<${Fragment} key=${renderId}>
      <div class="ou-working">${context.working.bannerView()}</div><h2 class="ou-h">Steps</h2><ol class="ou-map">${stepList(context)}</ol>
      ${data.parts ? html`<${PartsStrip} parts=${data.parts} touched=${story.partsTouched(step)} counts=${step ? undefined : data.parts.files} />` : null}
      ${context.freshness.sinceView(pieces.since)}<div class="ou-md">${withBoxes(nodes(pieces.story))}</div>${nodes(pieces.uncovered)}${context.shots.view()}${pieces.comments()}<div class="ou-fixes">${context.fixes.view()}</div>${files.filesBox(pieces.filesTitle, pieces.filesSummary, items)}<div class="ou-rebuild-box">${context.rebuild.boxView()}</div>
    </${Fragment}>`;
  }

  /** Works out the step on screen and draws it, then has the parts that write into it do so. */
  function render() {
    pieces = context.chapter()
      ? chapterPieces(context, context.chapter() as Chapter)
      : overviewPieces(context);
    renderId++;
    context.drafts.reset(); // the comments are drawn afresh
    context.viewed.compute(true); // the progress boxes draw from it, and the step list starts blank
    shell.redraw();
    context.questions.render();
    context.drafts.refresh(false);
    context.freshness.render();
    context.rebuild.render();
    context.shots.render();
    context.working.dimPage();
    $('.ou-body')!.scrollTop = 0;
  }

  return { render, view, ready: () => pieces !== null };
}
