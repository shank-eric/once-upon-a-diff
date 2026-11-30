/** BoardBuilder: one board build (the stages over the Board's stores) and the memory it keeps between builds. */
import os from 'node:os';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { BlankSessions } from '@once-upon-a-diff/adapters/claude-sessions/blank-sessions';
import { SessionTitles } from '@once-upon-a-diff/adapters/claude-sessions/titles';
import { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { WorktreeScanner } from '../worktrees/worktrees.ts';
import type { ListeningInput } from '../sessions/listening.ts';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { buildBoard } from '../stages/index.ts';
import type { SeenSession } from '../stages/sessions.ts';
import { type PrWatcher } from '../stages/pr-watcher.ts';
import type { BuildContext } from '../stages/types.ts';
import type { StageTimes } from '../stages/clock.ts';
import { takeLoopDelay } from '../loop-delay.ts';
import type { BoardOptions } from './options.ts';
import type { KeptLooks } from '../kept-looks.ts';

/** How long a build took (ms) and the one-minute load average when it finished. */
export interface BuildTiming {
  ms: number;
  load: number;
}

/** What a build reads: the Board's stores and looks. */
export interface BuildDeps {
  home: string;
  stories: StoryStore;
  review: PrWatcher;
  builds: Builds;
  options: BoardOptions;
  backlog: BacklogStore;
  scanner: WorktreeScanner;
  looks: KeptLooks;
}

/** The board build and what it remembers between builds: each session's status time, the session names, the liveness answers and the last build's timing. */
export class BoardBuilder {
  private deps: BuildDeps;

  private seen = new Map<string, SeenSession>();

  /** What the last build knew of the sessions, for the panel's Start listening (listenSessions). */
  private listeningNow: { input: ListeningInput } | null = null;

  /** How long the last build took and the machine's one-minute load then, for the page's timing line (/api/board's Server-Timing). */
  private lastBuild: BuildTiming | null = null;

  private blank = new BlankSessions();

  private titles = new SessionTitles();

  readonly liveness = new SubagentLiveness();

  /** the session each listener's wait ran in, for its handling beat (adoptHandlers) */
  private listenerSessions = new Map<string, string>();

  constructor(deps: BuildDeps) {
    this.deps = deps;
  }

  /** The last finished build's duration and the machine's load then; null before the first build. */
  timing(): BuildTiming | null {
    return this.lastBuild;
  }

  /** What the last build knew of the sessions: the input of Start listening, null before the first build. */
  listening(): ListeningInput | null {
    return this.listeningNow?.input ?? null;
  }

  async build(now: Date): Promise<BoardData> {
    const nowMs = now.getTime();
    const started = performance.now();
    const settings = readSettings(this.deps.home);
    const ctx: BuildContext = {
      home: this.deps.home,
      now,
      nowMs,
      settings: settings.board,
      repos: settings.repos,
      stories: this.deps.stories,
      review: this.deps.review,
      builds: this.deps.builds,
      lookups: this.deps.looks.lookups,
      sourceOverride: this.deps.options.source,
    };
    const built = await buildBoard(ctx, {
      seen: this.seen,
      blank: this.blank,
      titles: this.titles,
      liveness: this.liveness,
      listenerSessions: this.listenerSessions,
      backlog: this.deps.backlog,
      scanner: this.deps.scanner,
      learn: !!this.deps.options.keeper,
    });
    this.seen = built.seen;
    const took = performance.now() - started;
    this.lastBuild = { ms: Math.round(took), load: os.loadavg()[0] };
    this.logBuild(took, built.times);
    this.listeningNow = { input: built.listening };
    // what the build learned goes to the keeper, which writes stored cards and never throws: nothing it does reaches the board
    try {
      this.deps.options.keeper?.apply(built.learned);
    } catch {
      /* the keeper logs its own failures */
    }
    return built.data;
  }

  /** One line per build: where the time went (wall ms, and the part the event loop was busy, "busy": all code on the loop during the stage, other bridge work included, so an upper bound on what the stage blocks; the rest waited on git, gh or timers) and the loop's stall since the last build (other requests waiting). */
  private logBuild(took: number, times: StageTimes): void {
    const loop = takeLoopDelay();
    if (!this.deps.options.log) {
      return;
    }
    const stages = times
      .filter(([, spent]) => spent >= 10)
      .map(([stage, spent, blocked]) => `${stage} ${spent} (${blocked} busy)`)
      .join(', ');
    this.deps.options.log(
      `board build ${Math.round(took)} ms (${stages || 'no stage over 10 ms'}); event loop max ${loop.max} ms, p99 ${loop.p99} ms, p90 ${loop.p90} ms since the last build; load ${os.loadavg()[0].toFixed(2)}`,
    );
  }
}
