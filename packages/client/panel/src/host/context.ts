import type {
  BridgeStatus,
  Chapter,
  DraftAction,
  DraftsAnswer,
  FixesAct,
  FixesView,
  Freshness,
  Layout,
  ListenTarget,
  PanelPosition,
  PanelUi,
  Pulse,
  Question,
  QuestionAsk,
  QuestionMark,
  QuestionMarkExtra,
  QuestionMarksAnswer,
  ReadEvent,
  ReadInfo,
  RebuildAsk,
  RebuildView,
  ShotData,
  WorkingMark,
} from '@once-upon-a-diff/contracts/types';
import type { ListenOffer } from '@once-upon-a-diff/ui-kit/listen';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { FileStatus, StoryModel } from '../state/story-model.ts';
import type { InitialUi } from '../state/initial-ui.ts';
import type { PanelState } from '../state/panel-state.ts';
import type { HostPage, PanelHost } from './host.ts';
import type { Shell } from '../shell/type.ts';
import type { FileRefs } from '../components/file-refs.ts';
import type { Markdown } from '../components/markdown.ts';
import type { Expander } from '../reading/expand.ts';
import type { Filter } from '../reading/filter.ts';
import type { ViewedTracker } from '../reading/viewed/type.ts';
import type { FileList } from '../reading/file-list.ts';
import type { Scroller } from '../reading/scroll/type.ts';
import type { Navigation } from '../reading/navigation.ts';
import type { Body } from '../shell/body/type.ts';
import type { StatusLight } from '../components/status-light/type.ts';
import type { Markup } from '../components/markup.ts';
import type { FreshnessPart } from '../rebuild/freshness/type.ts';
import type { Rebuild } from '../rebuild/rebuild-part.ts';
import type { Shots } from '../shots/shots-part.ts';
import type { Reading } from '../reading/reading.ts';
import type { Marks } from '../rebuild/marks.ts';
import type { Drafts } from '../drafts/type.ts';
import type { Fixes } from '../fixes/type.ts';
import type { WorkingView } from '../fixes/working.ts';
import type { Questions } from '../ask/questions/type.ts';
import type { ChatDock } from '../ask/chat-dock.ts';

/** What the panel's host gives it. */
export interface PanelOptions {
  /** Link order: tokens, ui, panel, then the region sheets (REGION_SHEETS order). */
  stylesheets: { page: string; panel: string; regions: string[]; ui: string; tokens: string };
  initial?: InitialUi;
  onState?(state: PanelUi): void;
  onLayout?(layout: Layout): void;
  onPosition?(position: PanelPosition): void;
  onClose?(): void;
  ask?(question: QuestionAsk): Promise<unknown>;
  loadQuestions?(): Promise<Question[]>;
  markQuestions?(
    action: QuestionMark,
    ids: string[],
    extra?: QuestionMarkExtra,
  ): Promise<QuestionMarksAnswer>;
  /** Rejects with an Error whose `code` is `down`, `token` or `old`. */
  status?(): Promise<BridgeStatus>;
  /** Both reject with an Error that says why; without `listen` the panel shows the line to type by hand and no button. */
  listen?: {
    sessions(target: ListenTarget): Promise<ListenOffer>;
    start(sessionId: string, target: ListenTarget): Promise<void>;
    /** Queue the listen line for the next session in the checkout, for when nothing can be typed into (a hook claims it). */
    queue?(target: ListenTarget): Promise<void>;
  };
  drafts?: {
    load(): Promise<DraftsAnswer>;
    act(chapter: number, index: number, action: DraftAction, key?: string): Promise<DraftsAnswer>;
  };
  fixes?: {
    load(): Promise<FixesView>;
    act(body: FixesAct): Promise<FixesView>;
    note(id: string | null, changes: { body: string } | { delete: true }): Promise<unknown>;
    onChange?(view: FixesView): void;
  };
  working?(): Promise<{ marks?: WorkingMark[] } | null>;
  /** a local story's screenshots: the PNG kept in its folder as `file`. Only the local page passes it; without it the panel draws no Screens block. */
  shots?: { load(file: string): Promise<ShotData> };
  reloadPage?(): void;
  /** `signal` is the pulse poll's: aborted when a pulse times out or the panel is destroyed, so the host passes it to its call */
  pulse?(signal?: AbortSignal): Promise<Pulse>;
  /** Called about once a minute while the tab is hidden, so a story listener doesn't stop; `signal` is its poll's, to pass to the call. */
  stillOpen?(signal?: AbortSignal): Promise<unknown>;
  onPulse?(pulse: Pulse): void;
  onFilter?(filter: { n: number; all: boolean }): void;
  /** Called before a jump, so a page that folds files or lines can open them. */
  reveal?(rel: string, side?: Side, start?: number, end?: number): void;
  freshness?(): Promise<Freshness>;
  requestUpdate?(
    baseSha: string | null | undefined,
    options: { retell: boolean },
  ): Promise<unknown>;
  requestRebuild?(ask: RebuildAsk): Promise<{ rebuild?: RebuildView | null } | null>;
  onRead?(read: ReadEvent): unknown;
  reads?(): Promise<ReadInfo>;
  host?: string;
  commentsTitle?: string;
}

/** Everything a part of the panel can reach. */
export interface PanelContext {
  hostId: string;
  panelId: string;
  opts: PanelOptions;
  story: StoryModel;
  state: PanelState;
  /** the host as the reader sees it in text ("GitHub", "this page") */
  hostName: string;
  /** the host's link and posting members (host.ts), copied from the PanelHost */
  rangeLink: PanelHost['rangeLink'];
  backFromRange: PanelHost['backFromRange'];
  canPostDrafts: boolean;
  /** counts one UI-only action for the usage capture (the host's counter: host.ts) */
  count: PanelHost['count'];
  pageLoadedAt: number;
  commentsTitle: string;
  // the state's helpers (panel-state.ts)
  steps(): Chapter[];
  chapter(): Chapter | null;
  inChapter(): Set<string>;
  fileStatus(rel: string, step: number): FileStatus | null;
  saveState(): void;
  // the parts
  page: HostPage;
  shell: Shell;
  refs: FileRefs;
  markdown: Markdown;
  markup: Markup;
  expander: Expander;
  filter: Filter;
  viewed: ViewedTracker;
  fileList: FileList;
  scroll: Scroller;
  navigation: Navigation;
  body: Body;
  statusLight: StatusLight;
  freshness: FreshnessPart;
  rebuild: Rebuild;
  shots: Shots;
  reading: Reading;
  marks: Marks;
  drafts: Drafts;
  fixes: Fixes;
  working: WorkingView;
  chatDock: ChatDock;
  questions: Questions;
  destroy(): void;
}
