import { noPrWatcher, type PrWatcher } from './stages/pr-watcher.ts';
import { liveSessions } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { AddInput, EditInput, MoveTo } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { MergeLander } from '@once-upon-a-diff/state/queues/backlog/landing/merged';
import { WorktreeScanner } from './worktrees/worktrees.ts';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { BoardData, BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import type { CleanResult } from './worktrees/worktree-clean.ts';
import type { Sessions } from './sessions/sessions.ts';
import { wireBoard } from './board-wiring.ts';
import { BoardActions } from './actions.ts';
import { BoardBuilder, type BuildTiming } from './build.ts';
import { BoardCache } from './cache.ts';
import type { BoardOptions } from './options.ts';
import { KeptLooks } from './kept-looks.ts';

export { liveSessions, noPrWatcher };
export type { PrWatcher };
export { STALE_BOARD_MS } from './constants.ts';
export type { BuildTiming };

/** The longest idle() waits for the background looks before it abandons them. */
const IDLE_CAP_MS = 20_000;

/** The data behind /board/. The instance remembers when each session entered its status, since the registry's time is for its own. */
export class Board {
  private backlog: BacklogStore;
  /** marks a started card done when the PR for its branch merged (kicked by a build, never waited for) */
  private lander: MergeLander;

  /** The sessions a click may type into: Build story, Start listening and Assign (sessions.ts). */
  readonly sessions: Sessions;

  /** every git worktree, scanned in the background (worktrees.ts): a build reads what it has and never waits */
  private scanner: WorktreeScanner;

  private stopBackground: () => void;
  private home: string;
  private builder: BoardBuilder;
  private cache: BoardCache;
  private looks: KeptLooks;
  private actions: BoardActions;
  private options: BoardOptions;

  /** `options` are for tests: their own status source, clock, repo lookup and tab typing. */
  constructor(
    home: string,
    stories: StoryStore,
    review: PrWatcher,
    builds: Builds,
    options: BoardOptions = {},
  ) {
    this.home = home;
    this.options = options;
    const parts = wireBoard({
      home,
      stories,
      review,
      builds,
      options,
      now: () => this.now(),
      beforeBuild: () => this.landMerged(),
      snapshot: () => this.snapshot(),
    });
    this.cache = parts.cache;
    this.looks = parts.looks;
    this.stopBackground = parts.stopBackground;
    this.backlog = parts.backlog;
    this.lander = parts.lander;
    this.sessions = parts.sessions;
    this.scanner = parts.scanner;
    this.builder = parts.builder;
    this.actions = parts.actions;
  }

  private now(): Date {
    return (this.options.now || (() => new Date()))();
  }

  /** The last finished build's duration and the machine's load then; null before the first build. */
  buildTiming(): BuildTiming | null {
    return this.builder.timing();
  }

  /** Drops the kept answer so the next snapshot is built again (a click's change made outside the board: the page's next poll waits for the fresh build). */
  refresh(): void {
    this.cache.invalidate();
  }

  /** Returns false when it gave up at `capMs`: a caller that records the board must not accept that. */
  async idle(capMs = IDLE_CAP_MS): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const capped = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), capMs);
    });
    // a look that never answers (a scan of a big checkout folder under load) must not hang the teardown: past the cap the looks are abandoned
    const drained = await Promise.race([this.drain().then(() => true), capped]);
    clearTimeout(timer);
    this.looks.discardSave();
    return drained;
  }

  private async drain(): Promise<void> {
    while (this.cache.isBuilding || this.looks.pending) {
      await this.cache.settled();
      await this.looks.idle();
    }
    await this.looks.idle(); // once more when nothing was pending: it also drops an armed save of the looks
    await this.scanner.idle();
  }

  async close(): Promise<void> {
    this.stopBackground();
    await Promise.all([this.builder.close().catch(() => undefined), this.looks.close()]);
  }

  private landMerged(): void {
    this.looks.track(
      this.lander
        .kick()
        .then((landed) => {
          if (landed) {
            this.cache.invalidateBackground();
          }
        })
        .catch(() => undefined),
    );
  }

  /** The board last built, or null before the first build; never starts a build (the health reply's board check reads it). */
  lastBuilt(): BoardData | null {
    return this.cache.built();
  }

  /** Invariant (c) of ADR-26 for a board `lastBuilt` gave: card status against the board's column, worked out inside the build. */
  columnProblemsOf(data: BoardData): string[] | undefined {
    return this.builder.columnProblemsOf(data);
  }

  async snapshot(): Promise<BoardData> {
    return this.cache.snapshot();
  }

  async poll(): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    return this.cache.poll();
  }

  async rebuild(): Promise<BoardData> {
    return this.cache.rebuild();
  }

  focus(sessionId: string): Promise<void> {
    return this.sessions.focus(sessionId);
  }

  storyRepoOf(storyId: string): string | null {
    return this.sessions.storyRepoOf(storyId);
  }

  listenSessions(repo: string): ReturnType<Sessions['listenSessions']> {
    return this.sessions.listenSessions(repo);
  }

  listenOffer(repo: string): ReturnType<Sessions['listenOffer']> {
    return this.sessions.listenOffer(repo);
  }

  queueListen(repo: string | null, story: string | null): ReturnType<Sessions['queueListen']> {
    return this.sessions.queueListen(repo, story);
  }

  storyListenSessions(storyId: string): ReturnType<Sessions['storyListenSessions']> {
    return this.sessions.storyListenSessions(storyId);
  }

  type(
    kind: 'build' | 'listen',
    sessionId: string,
    repo: string | null,
    story: string | null = null,
  ): Promise<string> {
    return this.sessions.type(kind, sessionId, repo, story);
  }

  addBacklog(input: AddInput): BacklogItem {
    return this.actions.addBacklog(input);
  }

  moveBacklog(id: string, where: MoveTo, who: string): BacklogItem {
    return this.actions.moveBacklog(id, where, who);
  }

  editBacklog(id: string, input: EditInput, who: string): BacklogItem {
    return this.actions.editBacklog(id, input, who);
  }

  typedRepoNote(repo: string): string | null {
    return this.actions.typedRepoNote(repo);
  }

  somedayBacklog(id: string, aside: boolean, who: string): BacklogItem {
    return this.actions.somedayBacklog(id, aside, who);
  }

  holdBacklog(id: string, held: boolean, reason: string | null, who: string): BacklogItem {
    return this.actions.holdBacklog(id, held, reason, who);
  }

  dropBacklog(id: string, who: string): BacklogItem {
    return this.actions.dropBacklog(id, who);
  }

  async setVoicePaused(paused: boolean): Promise<void> {
    return this.actions.setVoicePaused(paused);
  }

  /** The voice session's lines as of now, for the voice panel's own short poll (no board build). */
  voiceLinesNow(session: string): Promise<BoardVoiceLine[]> {
    return this.actions.voiceLinesNow(session);
  }

  async startVoice(session?: string): Promise<{ voice: boolean }> {
    return this.actions.startVoice(session);
  }

  async stopVoice(): Promise<{ voice: boolean }> {
    return this.actions.stopVoice();
  }

  async cleanWorktree(dir: string, ack: string[], seen: string[] = []): Promise<CleanResult> {
    return this.actions.cleanWorktree(dir, ack, seen);
  }

  finishAgent(sid: string, name: string): { ledger: boolean } {
    return this.actions.finishAgent(sid, name);
  }

  stopListening(repo: string): void {
    return this.actions.stopListening(repo);
  }
}
