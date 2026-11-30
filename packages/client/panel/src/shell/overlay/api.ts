/*
 * What storyOverlay returns: the panel's handle on the page, for its host.
 */
import type { StoryData } from '@once-upon-a-diff/contracts/types';
import type { PanelContext } from '../../host/context.ts';

export function createApi(context: PanelContext, input: StoryData) {
  const { story, state, shell } = context;
  return {
    destroy: context.destroy,
    go: context.navigation.go,
    apply: context.filter.apply,
    scrollToLine: context.scroll.scrollToLine,
    scrollToFile: context.scroll.scrollToFile,
    jumpTo: context.scroll.jumpTo,
    refreshQuestions: context.questions.refresh,
    refreshFixes: context.fixes.refresh,
    sendFixes: context.fixes.sendNotes,
    setCollapsed: shell.setCollapsed,
    state,
    data: input,
    readLeave: context.reading.leave,
    get seen() {
      return context.filter.seen;
    },
    get health() {
      return context.statusLight.current;
    },
    get bodyScroll() {
      return shell.$('.ou-body')!.scrollTop;
    },
    refreshHealth: context.statusLight.refresh,
    summary() {
      const chapterCount = story.data.chapters.length;
      const label = state.n
        ? `chapter ${state.n} of ${chapterCount}`
        : `overview (${chapterCount} chapters)`;
      const seen = context.filter.seen;
      return `Once Upon a Diff: ${label}, ${seen.shown} of ${context.inChapter().size} files found on the page (${seen.found} file blocks seen, ${story.data.files.length} in the diff)`;
    },
  };
}
