/*
 * What the Files changed page's modules share: the PR page on screen (`current`), its story tags, and the page's own steps
 * as methods, so a step in one module can call one in another without the modules importing each other.
 */
import { filesChangedPr } from '@once-upon-a-diff/github-page/pages';
import type { StoredPanelUi } from '../../storage.ts';
import type { PrRef } from '../../tag-model.ts';
import type { createPrTags } from '../../pr-tags.ts';
import type { StoryOverlay } from '@once-upon-a-diff/panel/shell/overlay/index';
import type { FilesChangedPr } from '@once-upon-a-diff/github-page/pages';
import type { StatusError, StoryData } from '@once-upon-a-diff/contracts/types';

/** The PR page on screen, and its story once the bridge has one. */
export interface CurrentPage extends FilesChangedPr {
  pr: PrRef;
  id: string | null;
  version: string | null;
  data: StoryData | null;
  ui: StoredPanelUi;
  overlay: StoryOverlay | null;
  status: string;
  /** why the bridge couldn't answer, when `status` is its failure's message (the code's word, not the message's) */
  problem?: StatusError['code'];
  /** the commit-range path whose chapter it opened on, once per page */
  rangeFor?: string;
  /** the #ou-step-N URL it opened on, once per page */
  hashFor?: string;
  /** the #ou-ask URL it opened the Ask dock for, once per page */
  askFor?: string;
}

export const PANEL_ID = 'once-upon-panel';
export const TAG_ATTR = 'data-ou-files';

export const panelOnPage = () => !!document.getElementById(PANEL_ID);
export const prOfLocation = () => filesChangedPr(location.pathname);

/** One PR page at a time, and the steps its modules take on it. */
export interface FilesChangedPage {
  current: CurrentPage | null;
  syncing: boolean;
  tags: ReturnType<typeof createPrTags>;
  sync(): Promise<void>;
  mount(): void;
  unmount(): void;
  refreshTag(): void;
  tagAfterPanel(): Promise<void>;
  openPanel(): Promise<void>;
  checkForUpdates(version?: string | null): Promise<void>;
  keepPanelPlace(key?: string | null): Promise<void>;
}
