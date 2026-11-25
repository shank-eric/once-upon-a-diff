/*
 * The Files changed page's PR and its story: look the PR up, fetch its story, dock or remove the panel, and redraw it in place
 * when the story on disk changes (createFilesChangedPage, files-changed.ts, runs them).
 */
import { storyOverlay } from '@once-upon-a-diff/panel/shell/overlay';
import { rangeStepOf } from '@once-upon-a-diff/github-page/ranges';
import { withLayout } from '@once-upon-a-diff/panel/shell/layout';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { bridgeProblem } from '@once-upon-a-diff/bridge-client/client';
import { bridge, extensionAlive } from '../bridge.ts';
import { loadPanelUi, savePanelUi } from '../storage.ts';
import { stepOfHash, withAskDock } from '../tag-model.ts';
import { panelHost, panelOptions } from './files-changed-panel.ts';
import { panelOnPage, prOfLocation, type FilesChangedPage } from './files-changed-page.ts';
import type { Layout, StoryData } from '@once-upon-a-diff/contracts/types';

/** The panel's size across stories from the bridge's prefs.json, or null when the bridge doesn't answer (the PR's own saved size stands). */
async function bridgeLayout(): Promise<Layout | null> {
  const answer = await bridge.call(ROUTES.prefsRead);
  return answer.ok ? answer.body.layout || null : null;
}

async function fetchStory(id: string): Promise<StoryData | null> {
  const answer = await bridge.call(ROUTES.story, { params: { id } });
  return answer.ok ? answer.body : null;
}

export function unmount(page: FilesChangedPage) {
  if (page.current && page.current.overlay) {
    page.current.overlay.destroy();
  }
  if (page.current) {
    page.current.overlay = null;
  }
}

/** The step to open on, once per page: a "Since you read it" range's chapter, or a #ou-step-N from a PR-list tag. */
export function jumpStep(page: FilesChangedPage) {
  // only called with a story (mount). GitHub's diff of one "Since you read it" chapter's commits opens on that
  // chapter, once per page
  const range = rangeStepOf(page.current!.data!.chapters, location.pathname);
  if (range && page.current!.rangeFor !== location.pathname) {
    page.current!.rangeFor = location.pathname;
    return range;
  }
  // a PR-list "Story · 2 of 5 read" tag links Files changed#ou-step-N: open on the first unread chapter, once
  const hashStep = stepOfHash(location.hash);
  if (
    hashStep &&
    hashStep <= page.current!.data!.chapters.length &&
    page.current!.hashFor !== location.href
  ) {
    page.current!.hashFor = location.href;
    return hashStep;
  }
  return null;
}

export function mount(page: FilesChangedPage) {
  if (!page.current || !page.current.data || page.current.ui.hidden) {
    return;
  }
  if (page.current.overlay) {
    page.current.overlay.destroy();
  }
  const jump = jumpStep(page);
  // a PR-list "1 new answer" badge links Files changed#ou-ask: open the Ask dock, once per page
  const asked = withAskDock(page.current.ui, {
    hash: location.hash,
    href: location.href,
    opened: page.current.askFor,
  });
  page.current.askFor = asked.opened;
  const base = asked.panel;
  const storyId = page.current.id as string; // a story's page has its id
  page.current.overlay = storyOverlay(
    page.current.data,
    {
      initial: jump ? { ...base, n: jump, key: undefined, all: false } : base,
      ...panelOptions(page, page.current.key, storyId),
    },
    panelHost(storyId),
  );
}

/** Bring the page in line with the URL: mount, keep, or remove the panel. */
export async function sync(page: FilesChangedPage) {
  if (page.syncing || !extensionAlive()) {
    return;
  }
  page.syncing = true;
  try {
    const pr = prOfLocation();
    if (!pr) {
      unmount(page);
      page.current = null;
      return;
    }
    if (page.current && page.current.key === pr.key) {
      // GitHub can swap out <body> on in-page navigation, which takes the panel with it
      if (
        page.current.data &&
        !page.current.ui.hidden &&
        (!page.current.overlay || !panelOnPage())
      ) {
        mount(page);
      }
      return;
    }
    unmount(page);
    page.current = {
      ...pr,
      pr: { repo: `${pr.owner}/${pr.repo}`, number: pr.number },
      id: null,
      version: null,
      data: null,
      ui: {},
      overlay: null,
      status: 'loading',
    };
    const mine = page.current;
    const answer = await page.tags.look([page.current.pr], { force: true });
    if (page.current !== mine) {
      return;
    }
    if (!answer.ok) {
      page.current.status = answer.error || `HTTP ${answer.status}`;
      page.current.problem = bridgeProblem({ status: answer.status ?? 0, body: answer.body });
      return;
    }
    const result = page.tags.resultOf(page.current.pr);
    if (!result || result.state !== 'ready' || !result.story) {
      page.current.status = (result && result.state) || 'none'; // none, queued or building
      return;
    }
    const data = await fetchStory(result.story);
    if (page.current !== mine || !data) {
      return;
    }
    page.current.id = result.story;
    page.current.version = data.version;
    page.current.data = data;
    const [saved, layout] = await Promise.all([loadPanelUi(pr.key), bridgeLayout()]);
    page.current.ui = withLayout(saved, layout);
    page.current.status = 'ready';
    mount(page);
  } finally {
    page.syncing = false;
    page.refreshTag();
  }
}

/** When chapters.json changes on disk (Claude filled in a chapter), redraw in place. version: the pulse's, if known. */
export async function checkForUpdates(page: FilesChangedPage, version?: string | null) {
  if (!page.current || !page.current.id) {
    return;
  }
  let now = version;
  if (now === undefined) {
    const answer = await bridge.call(ROUTES.storyVersion, { params: { id: page.current.id } });
    now = answer.ok ? answer.body.version : null;
  }
  if (!page.current || now == null || now === page.current.version) {
    return;
  }
  const mine = page.current;
  const data = await fetchStory(page.current.id);
  if (page.current !== mine || !data) {
    return;
  }
  page.current.data = data;
  page.current.version = data.version;
  if (page.current.overlay) {
    page.current.ui = {
      ...page.current.overlay.state,
      hidden: false,
      bodyScroll: page.current.overlay.bodyScroll,
    };
    mount(page);
  }
}

/** Before a reload of our own: save the panel's step and scroll, so it comes back where it was. */
export async function keepPanelPlace(
  page: FilesChangedPage,
  key: string | null = page.current && page.current.key,
) {
  if (page.current && page.current.key === key && page.current.overlay) {
    page.current.ui = {
      ...page.current.overlay.state,
      hidden: false,
      bodyScroll: page.current.overlay.bodyScroll,
    };
    await savePanelUi(page.current.key, page.current.ui);
  }
}
