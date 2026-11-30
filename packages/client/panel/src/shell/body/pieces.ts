/*
 * What the step on screen says, worked out once per render: the Overview's and a chapter's text, their drafted comments and file list.
 */
import { html as markup } from '@once-upon-a-diff/terms/html';
import { refAttrs } from '../../components/ref-attrs.ts';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { SinceModel } from '../../rebuild/freshness/type.ts';
import { plural } from '@once-upon-a-diff/terms/text';
import type { PanelContext } from '../../host/context.ts';
import type { Chapter } from '@once-upon-a-diff/contracts/types';

const UNCOVERED_SHOWN = 12; // hunk links in the Overview's note before "and N more"

/** What the step says, worked out once per render: the markup the story's text and the drafted comments are, and which files it lists. */
export interface Pieces {
  step: number;
  since: SinceModel | null;
  story: unknown;
  uncovered: unknown;
  /** the drafted comments' view (a function: parts hand the views their data fresh at each draw) */
  comments: () => VNode | null;
  filesTitle: string;
  filesSummary: string;
  entries: Chapter['files'] | { rel: string }[];
}

export function overviewPieces(context: PanelContext): Pieces {
  const { story } = context;
  const { data } = story;
  const { markdown, inline } = context.markdown;
  context.refs.startStep(story.allRels, data.overview_refs);
  const intro = story.overviewMarkdown
    ? markdown(story.overviewMarkdown)
    : markup`${data.summary && markup`<p>${inline(data.summary)}</p>`}${data.plan && markup`<p>${inline(data.plan)}</p>`}`;
  return {
    step: 0,
    since: null,
    story: intro,
    uncovered: quietNotes(context),
    comments: () => context.drafts.allCommentsView(),
    filesTitle: `All files (${data.files.length})`,
    filesSummary: `${data.chapters.length} chapters`,
    entries: data.files,
  };
}

/** The Overview's quiet notes: the hunks no chapter points at, and the places told thinly. */
function quietNotes(context: PanelContext) {
  const { data } = context.story;
  const missed = uncoveredHtml(context);
  const thin = data.thin_hunks
    ? markup`<p class="ou-quiet ou-thin">${plural(data.thin_hunks, 'hunk')} told thinly: a long hunk with refs on a line or two, or a long file told whole in one chapter.</p>`
    : null;
  return missed || thin ? markup`${missed}${thin}` : null;
}

/** A quiet note on the Overview: changed hunks no chapter points at (once-upon's build allowed them), as line links. */
function uncoveredHtml(context: PanelContext) {
  const { data } = context.story;
  const hunks = (data.uncovered_hunks || []).flatMap((file) =>
    file.hunks.map((hunk) => ({ rel: file.rel, hunk })),
  );
  if (!hunks.length) {
    return null;
  }
  const shown = hunks
    .slice(0, UNCOVERED_SHOWN)
    .map(
      ({ rel, hunk }, i) => markup`${i ? ', ' : ''}<code ${refAttrs(rel, hunk)}>${hunk.ref}</code>`,
    );
  const more = hunks.length > UNCOVERED_SHOWN ? ` and ${hunks.length - UNCOVERED_SHOWN} more` : '';
  return markup`<p class="ou-quiet ou-uncovered">${plural(hunks.length, 'changed hunk')} no chapter points at: ${shown}${more}.</p>`;
}

export function chapterPieces(context: PanelContext, chapter: Chapter): Pieces {
  const { state } = context;
  const { markdown, inline } = context.markdown;
  const files = context.fileList;
  context.refs.startStep(
    chapter.files.map((file) => file.rel),
    chapter.refs,
  );
  const storyHtml = context.refs.storyWithPills(() => {
    if (!chapter.unwritten && chapter.narrative.trim()) {
      return markdown(chapter.narrative);
    }
    const headline =
      chapter.headline && markup`<p><strong>${inline(chapter.headline)}</strong></p>`;
    const scenario = chapter.scenario && markup`<p>The scenario: ${inline(chapter.scenario)}</p>`;
    const summary = chapter.summary && markup`<p>${inline(chapter.summary)}</p>`;
    const note = chapter.unwritten
      ? "This chapter is being written. It'll show up here in a moment."
      : "This chapter's story isn't written yet.";
    return markup`${headline}${scenario}${summary}<p class="ou-empty">${note}</p>`;
  });
  return {
    step: state.n,
    since: context.freshness.sinceModel(chapter),
    story: storyHtml,
    uncovered: null,
    // the comments resolve their file names after the story and before the file list, as references do in reading order
    comments: () => context.drafts.chapterCommentsView(chapter),
    filesTitle: `Files in this chapter (${chapter.files.length})`,
    filesSummary: files.filesSummary(state.n),
    entries: chapter.files,
  };
}
