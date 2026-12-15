/**
 * The agent board: its constructor wires the cache (board-cache.ts), the background looks (kept-looks.ts), the build
 * (board-build.ts) and the actions (board-actions.ts), and Board's methods hand each call to the one that owns it. What the data holds, where each source is read and how
 * a card is made is in stages/ (stages/index.ts has the stages and the sources). What a click on the board does to other
 * tools is in ADR-11: Board has the actions, which are the board's writes, and landing a card whose PR merged (landMerged).
 */
import { noPrWatcher, type PrWatcher } from './stages/pr-watcher.ts';
import { liveSessions } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { AddInput, EditInput, MoveTo } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { MergeLander } from '@once-upon-a-diff/state/queues/backlog/land-merged';
import { WorktreeScanner } from './worktrees/worktrees.ts';
import type { CleanResult } from './worktrees/worktree-clean.ts';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { BoardData, BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import { onBackgroundChange } from '@once-upon-a-diff/adapters/change-signal';
import { Sessions } from './sessions/sessions.ts';
import { BoardActions } from './actions.ts';
import { BoardBuilder, type BuildTiming } from './build.ts';
import { BoardCache } from './cache.ts';
import type { BoardOptions } from './options.ts';
import { KeptLooks } from './kept-looks.ts';
import { SLOW_CAP, SpawnGate, gatedRunner } from './spawn-gate.ts';
import { runCommand } from '@once-upon-a-diff/adapters/os';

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
    this.cache = new BoardCache({
      build: (now) => this.builder.build(now),
      beforeBuild: () => this.landMerged(),
      now: () => this.now(),
      staleMs: () => this.options.staleMs ?? 0,
      limitMs: this.options.buildLimitMs,
      log: this.options.log,
    });
    const invalidate = () => this.cache.invalidate();
    const invalidateBackground = () => this.cache.invalidateBackground();
    const invalidateSoft = () => this.cache.invalidateSoft();
    // the looks', the scan's and the review watcher's quick git calls start through one gate, so a burst of them never stalls the loop in one tick
    const gate = options.spawnGate ?? new SpawnGate();
    // the slow calls (an ahead look's ls-remote, the scan's du, the review watcher's gh asks) have a small gate of their own: a quick look a build waits on never queues behind one
    const slowGate = options.slowGate ?? new SpawnGate(SLOW_CAP);
    this.looks = new KeptLooks({
      home,
      options,
      gate,
      slowGate,
      invalidate: invalidateBackground,
      invalidateSoft,
    });
    // a background look in an adapter (iTerm's tabs, Larmor's lines) that found a change: the next poll must show it
    this.stopBackground = onBackgroundChange(invalidateSoft);
    // the review watcher wrote a mark or approval (merged, head moved): a background change, so the last board is served while the rebuild runs
    review.onWrite = invalidateBackground;
    this.backlog = new BacklogStore(home);
    this.lander = new MergeLander(
      this.backlog,
      options.checkMerged ?? (async () => null),
      () => this.now().getTime(),
      undefined,
      () => readAgents(this.home).agents,
    );
    this.sessions = new Sessions(
      home,
      stories,
      {
        snapshot: () => this.snapshot(),
        listening: () => this.builder.listening(),
        invalidate,
      },
      { typeLine: options.typeLine, source: options.source },
    );
    this.scanner = new WorktreeScanner({
      home,
      dirs: () => readSettings(home).checkoutDirs,
      onChange: invalidateSoft,
      run: gatedRunner(gate, slowGate, options.worktreeRun ?? runCommand),
    });
    this.builder = new BoardBuilder({
      home,
      stories,
      review,
      builds,
      options,
      backlog: this.backlog,
      scanner: this.scanner,
      looks: this.looks,
    });
    this.actions = new BoardActions({
      home,
      backlog: this.backlog,
      scanner: this.scanner,
      review,
      liveness: this.builder.liveness,
      now: () => this.now(),
      invalidate,
    });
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

  /**
   * Resolves once the build and the background looks in flight are in (a build adds looks as its stages reach them, and a look
   * can start another, so it loops), the worktree scan included: a test that is done with its board waits here so no git
   * child or timer outlives it. Past `capMs` it gives the looks up and returns, so a teardown never hangs. Returns whether
   * it drained (true) or gave up at the cap (false): a caller that records the board must not accept a cap.
   */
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

  /**
   * Stops listening for background changes (the bridge closing): a closed board's cache is no longer dropped. Resolves once the
   * worker is stopped and the looks file's writes in flight have landed.
   */
  async close(): Promise<void> {
    this.stopBackground();
    await Promise.all([this.builder.close().catch(() => undefined), this.looks.close()]);
  }

  /**
   * Lands the cards whose PR merged (land-merged.ts), in the background: a build never waits for it, and an error
   * in it (or a slow gh) never reaches the board. A landing drops the kept snapshot so the next poll shows the card in Done.
   */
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

  /**
   * Pause or resume voice from the board, through Larmor's voice_ctl (the menu bar's Pause and Resume). Larmor refuses to
   * pause when voice is not on (a 409 with its reason); resuming is always fine.
   */
  async setVoicePaused(paused: boolean): Promise<void> {
    return this.actions.setVoicePaused(paused);
  }

  /** The voice session's lines as of now, for the voice panel's own short poll (no board build). */
  voiceLinesNow(session: string): Promise<BoardVoiceLine[]> {
    return this.actions.voiceLinesNow(session);
  }

  /**
   * Start voice from the board: Larmor's voice_ctl `start` types /larmor into the session's tab (the last voice session when
   * none is given) and waits for voice to come on in it. Larmor makes every check (voice already on, engine not ready, the
   * session busy or gone, no iTerm) and its reason comes back as a 409. Takes up to about 30 s.
   */
  async startVoice(session?: string): Promise<{ voice: boolean }> {
    return this.actions.startVoice(session);
  }

  async stopVoice(): Promise<{ voice: boolean }> {
    return this.actions.stopVoice();
  }

  /**
   * Clean up a worktree on the page's click (worktree-clean.ts has the checks). Who works in it is looked at now, from the
   * session registry and the agent registry, not from the last snapshot.
   */
  async cleanWorktree(dir: string, ack: string[], seen: string[] = []): Promise<CleanResult> {
    return this.actions.cleanWorktree(dir, ack, seen);
  }

  /**
   * A finished agent's card's Finish: the card leaves the board now, and comes back only if the agent does something more
   * (a later event or beat). The agent is looked up in the registry again, never taken from the page. One still waiting
   * on a question is finished through the registry (which writes its `[done]` ledger line when the settings name a
   * ledger); one that is done, failed or stopped needs nothing. A working agent, or one parked on your story review, is
   * refused.
   */
  finishAgent(sid: string, name: string): { ledger: boolean } {
    return this.actions.finishAgent(sid, name);
  }

  stopListening(repo: string): void {
    return this.actions.stopListening(repo);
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

  /**
   * The board page's poll: like snapshot(), but a board under `staleMs` old is answered at once while a new build runs behind it.
   * `staleForMs` is how old that answer is, 0 when it is not a stale one.
   */
  async poll(): Promise<{ data: BoardData; staleForMs: number; refreshError: string | null }> {
    return this.cache.poll();
  }

  /**
   * Drops the kept answer and answers with a snapshot built after this call. A build already running started before whatever
   * changed (so its asks to GitHub predate it): it is waited out, and not used.
   */
  async rebuild(): Promise<BoardData> {
    return this.cache.rebuild();
  }

  /*
   * Build story, Start listening and focus live in Sessions (`board.sessions`, which the bridge's routes call). These
   * stay for callers that hold a Board.
   */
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
}
