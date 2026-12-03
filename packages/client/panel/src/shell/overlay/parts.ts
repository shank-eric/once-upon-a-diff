/*
 * The overlay's build: the shared context, then the page's adapter and every part (each gets the context and reaches the others
 * through it at call time).
 */
import { createPanelState, stateHelpers } from '../../state/panel-state.ts';
import type { StoryModel } from '../../state/story-model.ts';
import { createShell } from '../shell/index.ts';
import { createFileRefs } from '../../components/file-refs.ts';
import { createMarkdown } from '../../components/markdown.ts';
import { createExpander } from '../../reading/expand.ts';
import { createFilter } from '../../reading/filter.ts';
import { createViewedTracker } from '../../reading/viewed/index.ts';
import { createFileList } from '../../reading/file-list.ts';
import { createScroller } from '../../reading/scroll/index.ts';
import { createNavigation } from '../../reading/navigation.ts';
import { createBody } from '../body/index.ts';
import { createStatusLight } from '../../components/status-light-part.ts';
import { createMarkup } from '../../components/markup.ts';
import { createFreshness } from '../../rebuild/freshness-part.ts';
import { createRebuild } from '../../rebuild/rebuild-part.ts';
import { createShots } from '../../shots/shots-part.ts';
import { createReading } from '../../reading/reading.ts';
import { createMarks } from '../../rebuild/marks.ts';
import { createDrafts } from '../../drafts/draft-comments.ts';
import { createQuestions } from '../../ask/questions/index.ts';
import { createChatDock } from '../../ask/chat-dock.ts';
import { createFixes } from '../../fixes/fixes-part.ts';
import { createWorking } from '../../fixes/working.ts';
import type { PanelContext, PanelOptions } from '../../host/context.ts';
import type { PanelHost } from '../../host/host.ts';

const HOST_ID = 'once-upon-panel'; // the element on the page; the panel itself lives in its shadow root
const PANEL_ID = 'ou-panel'; // both are spelled out in panel/css/page.css, panel/css/panel.css and the region sheets
/** The shared context, with what the parts need before any of them is built: the story, the state and the host's hooks. */
export function createContext(
  story: StoryModel,
  opts: PanelOptions,
  host: PanelHost,
): PanelContext {
  const initial = opts.initial || {};
  // the parts go on below, before any of them is called: each reaches the others through it at call time
  const context = {
    hostId: HOST_ID,
    panelId: PANEL_ID,
    opts,
    story,
    state: createPanelState(story, initial),
    hostName: opts.host || 'the host page',
    // when this page loaded: a draft added after it isn't on the page yet
    pageLoadedAt: (globalThis.performance && performance.timeOrigin) || Date.now(),
    commentsTitle: opts.commentsTitle || 'Draft comments',
    count: (name) => host.count(name),
    rangeLink: (prUrl, since) => host.rangeLink(prUrl, since),
    backFromRange: (prUrl, since) => host.backFromRange(prUrl, since),
    canPostDrafts: host.canPostDrafts,
  } as PanelContext;
  Object.assign(context, stateHelpers(context));
  return context;
}

/** Builds the page's adapter and every part, each reaching the others through the context at call time. */
export function buildParts(context: PanelContext, host: PanelHost) {
  const { story } = context;
  // each module gets the context and reaches the others through it at call time
  context.page = host.createPage({
    shaToPath: story.shaToPath,
    pathToSha: story.pathToSha,
    allPaths: story.allPaths,
    hostId: HOST_ID,
    panelId: PANEL_ID,
  });
  context.shell = createShell(context);
  context.refs = createFileRefs(context);
  context.markdown = createMarkdown(context);
  context.markup = createMarkup(context);
  context.expander = createExpander(context);
  context.filter = createFilter(context);
  context.viewed = createViewedTracker(context);
  context.fileList = createFileList(context);
  context.scroll = createScroller(context);
  context.navigation = createNavigation(context);
  context.body = createBody(context);
  context.statusLight = createStatusLight(context);
  context.freshness = createFreshness(context);
  context.rebuild = createRebuild(context);
  context.shots = createShots(context);
  context.reading = createReading(context);
  context.marks = createMarks(context);
  context.drafts = createDrafts(context);
  context.fixes = createFixes(context);
  context.working = createWorking(context);
  context.chatDock = createChatDock(context);
  context.questions = createQuestions(context);
}
