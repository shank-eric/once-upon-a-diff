/*
 * Once Upon a Diff panel. It started as the once-upon skill's GitHub overlay
 * snippet, since retired, and is loaded two ways:
 *   - by the extension's content script on a GitHub PR's /changes or /files page
 *   - by the bridge's local page (the bridge package's public/local.js), whose diff view uses
 *     the same DOM shapes as GitHub's /changes page
 *
 * It adds a side panel, hides other chapters' files with display:none and
 * scrolls the page. It never clicks the host page's comment, review or approve
 * controls, never submits the host page's forms and makes no network calls
 * itself. It clicks only two kinds of host control, and only on the reviewer's
 * own click in the panel:
 *   - expand controls, from a file or line link: the file's own expand toggle if
 *     it's collapsed (Viewed and large files collapse), "Load diff", then the hunk
 *     expanders until the line is on the page. GitHub fetches the lines with the
 *     page's own settings, so ?w=1 holds.
 *   - one file's own Viewed toggle, from that file's "Mark viewed" button (or its
 *     "Viewed ✓", which unticks it). One click, one file: nothing ticks Viewed on
 *     its own, on a step change, in bulk or for any other file. Saving the step, reporting position and sending
 * questions all go through callbacks the caller passes in `opts`, and the
 * caller decides where they go (the extension sends them to the bridge
 * through its service worker).
 *
 * The panel is split by job under ./panel/ (see the README's Code layout). This
 * module wires them together: each gets the shared `context` and reaches the
 * others through it at call time, so no module imports another's state.
 *
 * host is the app's side of the panel (host.ts): the diff page's adapter and the bridge's client. opts is what it does with the
 * panel's events, and bridgeOptions(host) (bridge-options.ts) fills in the calls every host makes the same way.
 *
 * opts:
 *   stylesheets    {page, panel, regions, ui, tokens}: the URLs of the panel's page.css and panel.css (src/css/), the region sheets (sheets.ts's REGION_SHEETS, in order), ui-kit/ui.css and ui-kit/tokens.css as the host serves them (required)
 * and all optional:
 *   initial        {n, all, collapsed, width, chatOpen, chatHeight, ...} to start from (a saved step)
 *   onState(s)     called with {n, all, collapsed, width, chatOpen, chatHeight, ...} whenever they change
 *   onLayout(l)    called with {width} or {chatHeight} when the reader drags the panel's edge or the dock's top, so the
 *                  host can keep the size for every story (panel/shell/layout.ts)
 *   onPosition(p)  called with {step, chapter, file} when the step or the file at the top of the screen changes (debounced)
 *   onClose()      called after the x button removes the panel
 *   ask(q)         send a question {text, step, chapter, file}; returns a Promise
 *   loadQuestions() returns a Promise of [{id, at, step, text, file, dismissed, collapsed, handed_to, answers: [{at, text, by}]}]
 *   markQuestions(action, ids, extra) saves what the reviewer did with questions: dismiss, restore, collapse, expand,
 *                  read, unread, read_all, or clear (dismiss every one in the story); returns a Promise of
 *                  {questions, cleared}. A read's extra is {seen: {<question id>: newest answer `at` drawn}, auto}
 *   status()       returns a Promise of the bridge's /api/status ({bridge, story, listening});
 *                  it rejects with err.code 'down', 'token' or 'old' when the bridge can't say. Drives the status light.
 *   drafts         {load(), act(chapter, index, action)}: each returns a Promise of {drafts: [{chapter, index, status:
 *                  'draft'|'posted'|'pending', dismissed, url, added}], error}. action is dismiss, restore, review
 *                  (Add to my review), fix (Add to fix before push, on PR and local stories) or settle (an added draft has
 *                  shown up, see draftView).
 *   fixes          {load(), act(body), note(id, changes), onChange(view)}: fix before push (panel/fixes.js). load and act
 *                  (POST .../fixes {action: send|auto|take_back}) return a Promise of {notes, auto_send, to, requests};
 *                  note(id, {body} | {delete: true}) changes a draft note; onChange(view) is called when they change
 *   working()      returns a Promise of the bridge's GET /working ({marks: [{consumer, files: [{path, ranges}],
 *                  started_at, at}]}): the files a Claude session says it's changing, dimmed until it's done
 *   reloadPage()   reloads the page, keeping the panel's step and scroll; offered on a draft just added to the review
 *   pulse()        returns a Promise of the bridge's GET /pulse ({version, questions_rev, drafts_rev, fixes_rev, working_rev,
 *                  listening, answering}),
 *                  asked every 5s while the tab shows: the questions, drafts and status light look again only when
 *                  their part changed
 *   stillOpen()    called about once a minute while the tab is hidden (it makes no pulse then): the host tells the bridge the
 *                  story is still open, so a story listener doesn't stop for a reader with the tab in the background. It does
 *                  nothing else: freshness, position and the rest wait for the tab to show again
 *   onPulse(p)     called with each pulse, so the host can reload the story when its version moved
 *   onFilter(f)    called after each filter pass with {n, all}; the local page folds other chapters' lines with it
 *   reveal(rel, side, start, end)  called before a jump to a file (rel only) or lines, so a page that folds files or lines can open them
 *   freshness()    returns a Promise of {state: 'current'|'stale'|'unknown'|'n/a', story_head, current_head, newer,
 *                  changed_files, chapters_touched, updated, error}: is the story up to date with the PR's latest commit?
 *                  updated ({from, to, newer, retold, changed_files, chapters_touched}) is a current story's last update
 *                  when it has no "Since you read it" chapter, so the panel can still say what's new
 *   requestUpdate(base_sha, {retell}) asks for the story to be updated from that commit (a build request, mode 'update'):
 *                  by default a "Since you read it" chapter for the new commits, or with retell a whole new story
 *   requestRebuild({mode, from_step, guidance}) asks for the story to be told again (a build request, mode 'rebuild',
 *                  or 'rebuild_from' with from_step: chapters before it stay as they are); returns a Promise of
 *                  {rebuild}. The pulse's `rebuild` ({state, mode, from_step, requested_at, done_at, note}) says how it stands
 *   onRead(r)      called with {chapter (its key), step, title, reason: 'time'|'viewed'|'inferred', seconds, head_sha} when the reviewer
 *                  leaves a chapter they spent READ_MS on (counted while the tab shows), or ticks the last of its files viewed,
 *                  or ('inferred') the page already had all its files Viewed and read.json has no record of it
 *   reads()        returns a Promise of the bridge's GET /read: {reads, since, changed: [{step, files}],
 *                  stale_comments: [{step, index}]}: what changed in chapters they read, after they read them
 *   host           name of the page that owns the diff, for messages ("GitHub")
 *   commentsTitle  heading for the chapter's drafted comments ("Draft comments")
 */

import { createStoryModel } from '../../state/story-model.ts';
import { buildParts, createContext } from './parts.ts';
import { createApi } from './api.ts';
import { createPulseWatcher } from './pulse.ts';
import type { StoryData } from '@once-upon-a-diff/contracts/types';
import type { PanelOptions } from '../../host/context.ts';
import type { PanelHost } from '../../host/host.ts';

export type { PanelContext, PanelOptions } from '../../host/context.ts';
export type { InitialUi } from '../../state/initial-ui.ts';

// the pure helpers the content script, the local page and the tests use
export { draftView, shownIn } from '../../drafts/drafts/index.ts';
export { fixSummary } from '../../fixes/fixes/index.ts';
export { changingOf } from '../../fixes/working.ts';
export { chapterKeyOf, finishedInOf, chapterNumbers } from '@once-upon-a-diff/terms/chapters';
export { inferReadSteps, viewedEarlyCheck } from '../../reading/read-checks.ts';
export { placePills, pillMarker } from '../../components/file-refs.ts';
export { requestLine } from '../../rebuild/freshness/index.ts';
export { rebuildAsk, rebuildLine } from '../../rebuild/rebuild.ts';
export { expandDirOf, expandStep, EXPAND_ALL_FAR } from '../../reading/expand.ts';

export function storyOverlay(input: StoryData, opts: PanelOptions, host: PanelHost) {
  if (window.__onceUponOverlay) {
    window.__onceUponOverlay.destroy();
  }
  const story = createStoryModel(input);
  const initial = opts.initial || {};
  const context = createContext(story, opts, host);
  const { state } = context;

  const pulse = createPulseWatcher(context);

  buildParts(context, host);
  context.shell.isolateKeys();
  pulse.start();
  pulse.watchPage();

  function destroy() {
    context.reading.leave();
    context.reading.destroy();
    context.filter.destroy();
    context.shell.clearMessageTimer();
    context.questions.destroy();
    context.chatDock.destroy();
    context.working.destroy();
    context.drafts.destroy();
    context.navigation.destroy();
    context.scroll.destroy();
    pulse.stop();
    context.expander.cancel();
    context.shell.stopResizing();
    context.filter.unhideAll();
    context.shell.unmount();
    context.viewed.destroy();
    if (window.__onceUponOverlay === api) {
      delete window.__onceUponOverlay;
    }
  }
  context.destroy = destroy;

  const { shell } = context;
  shell.mount();
  shell.setWidth(
    Number.isFinite(initial.width)
      ? state.width
      : Math.min(state.width, Math.round(window.innerWidth * 0.4)),
  );
  shell.setCollapsed(state.collapsed);
  context.chatDock.setOpen(state.chatOpen);
  context.body.render();
  if (Number.isFinite(initial.bodyScroll)) {
    shell.$('.ou-body')!.scrollTop = initial.bodyScroll as number; // a live redraw keeps your place
  }
  context.drafts.refresh(true);
  context.freshness.refresh();
  context.reading.refresh();
  context.reading.start();
  context.filter.apply();
  context.filter.watch();
  context.navigation.reportPosition();

  const api = createApi(context, input);
  window.__onceUponOverlay = api;
  return api;
}

/** What storyOverlay returns: the panel on the page, for its host. */
export type StoryOverlay = ReturnType<typeof storyOverlay>;
