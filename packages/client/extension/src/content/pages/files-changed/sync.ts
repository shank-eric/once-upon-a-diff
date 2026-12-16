/*
 * The Files changed page's PR and its story: look the PR up, fetch its story, dock or remove the panel, and redraw it in place
 * when the story on disk changes (createFilesChangedPage, files-changed.ts, runs them).
 */
import { storyOverlay } from '@once-upon-a-diff/panel/shell/overlay/index';
import { rangeStepOf } from '@once-upon-a-diff/github-page/ranges';
import { withLayout } from '@once-upon-a-diff/panel/shell/layout';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { bridgeProblem } from '@once-upon-a-diff/bridge-client/client';
import { bridge, extensionAlive } from '../../bridge.ts';
import { loadPanelUi, savePanelUi } from '../../storage.ts';
import { stepOfHash, withAskDock } from '../../tag-model.ts';
import { panelHost, panelOptions } from './panel.ts';
import { panelOnPage, prOfLocation, type CurrentPage, type FilesChangedPage } from './page.ts';
import type { Layout, StoryData } from '@once-upon-a-diff/contracts/types';

/** The panel's size across stories from the bridge's prefs.json, or null when the bridge doesn't answer (the PR's own saved size stands). */
async function bridgeLayout(): Promise<Layout | null> {
  const answer = await bridge.call(ROUTES.prefsRead);
  return answer.ok ? answer.body.layout || null : null;
}

async function latestVersion(id: string): Promise<string | null> {
  const answer = await bridge.call(ROUTES.storyVersion, { params: { id } });
  return answer.ok ? answer.body.version : null;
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

const isPanelLost = (current: CurrentPage) =>
  !!current.data && !current.ui.hidden && (!current.overlay || !panelOnPage());

function failedLook(
  current: CurrentPage,
  answer: { error?: string | null; status?: number; body?: unknown },
) {
  current.status = answer.error || `HTTP ${answer.status}`;
  current.problem = bridgeProblem({ status: answer.status ?? 0, body: answer.body });
}

async function findStory(page: FilesChangedPage, mine: CurrentPage): Promise<string | null> {
  const answer = await page.tags.look([mine.pr], { force: true });
  if (page.current !== mine) {
    return null;
  }
  if (!answer.ok) {
    failedLook(mine, answer);
    return null;
  }
  const result = page.tags.resultOf(mine.pr);
  if (!result || result.state !== 'ready' || !result.story) {
    mine.status = (result && result.state) || 'none'; // none, queued or building
    return null;
  }
  return result.story;
}

async function loadStory(page: FilesChangedPage, mine: CurrentPage, prKey: string) {
  const storyId = await findStory(page, mine);
  if (!storyId) {
    return;
  }
  const data = await fetchStory(storyId);
  if (page.current !== mine || !data) {
    return;
  }
  mine.id = storyId;
  mine.version = data.version;
  mine.data = data;
  const [saved, layout] = await Promise.all([loadPanelUi(prKey), bridgeLayout()]);
  mine.ui = withLayout(saved, layout);
  mine.status = 'ready';
  mount(page);
}

async function syncPage(page: FilesChangedPage) {
  const pr = prOfLocation();
  if (!pr) {
    unmount(page);
    page.current = null;
    return;
  }
  if (page.current && page.current.key === pr.key) {
    if (isPanelLost(page.current)) {
      mount(page);
    }
    return;
  }
  unmount(page);
  const mine: CurrentPage = {
    ...pr,
    pr: { repo: `${pr.owner}/${pr.repo}`, number: pr.number },
    id: null,
    version: null,
    data: null,
    ui: {},
    overlay: null,
    status: 'loading',
  };
  page.current = mine;
  await loadStory(page, mine, pr.key);
}

/** Bring the page in line with the URL: mount, keep, or remove the panel. */
export async function sync(page: FilesChangedPage) {
  if (page.syncing || !extensionAlive()) {
    return;
  }
  page.syncing = true;
  try {
    await syncPage(page);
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
  const now = version === undefined ? await latestVersion(page.current.id) : version;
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
