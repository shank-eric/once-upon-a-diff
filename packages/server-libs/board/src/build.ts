/** BoardBuilder: one board build (the stages over the Board's stores) and the memory it keeps between builds. */
import os from 'node:os';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { BlankSessions } from '@once-upon-a-diff/adapters/claude-sessions/blank-sessions';
import { SessionTitles } from '@once-upon-a-diff/adapters/claude-sessions/titles';
import { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { WorktreeScanner } from './worktrees/worktrees.ts';
import type { ListeningInput } from './sessions/listening.ts';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import type { BuiltBoard } from './stages/index.ts';
import type { SeenSession } from './stages/sessions.ts';
import { type PrWatcher } from './stages/pr-watcher.ts';
import { BUILD_LIMIT_MS } from './constants.ts';
import { PassFailed, runStages } from './pass.ts';
import { PassHost } from './worker-host.ts';
import { StageClock, type StageTimes } from './stages/clock.ts';
import { applyKicks, loadFacts, type BuildFacts, type Kick } from './facts.ts';
import { SessionSourcesKeeper } from './sessions/session-sources.ts';
import { takeLoopDelay } from './loop-delay.ts';
import type { BoardOptions } from './options.ts';
import type { KeptLooks } from './kept-looks.ts';

/** How many times a build runs over when git questions had no kept answer (each pass fills what the last asked). */
const MAX_PASSES = 4;

/** The stage times of every pass of a build added up by stage, in the order the stages first ran. */
function sumStages(times: StageTimes): StageTimes {
  const sums = new Map<string, [number, number]>();
  for (const [stage, spent, busy] of times) {
    const sum = sums.get(stage) ?? [0, 0];
    sums.set(stage, [sum[0] + spent, sum[1] + busy]);
  }
  return [...sums].map(([stage, [spent, busy]]) => [stage, spent, busy]);
}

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
  private columnProblems = new WeakMap<BoardData, string[]>();

  private blank = new BlankSessions();

  private titles = new SessionTitles();
  private sources: SessionSourcesKeeper;

  readonly liveness = new SubagentLiveness();

  /** the session each listener's wait ran in, for its handling beat (adoptHandlers) */
  private listenerSessions = new Map<string, string>();

  /** the worker thread the passes run in (started on the first pass, when the worker is on) */
  private host: PassHost | null = null;

  /** Set by `close()`: a drain still running stops before its next kick. */
  private closed = false;

  constructor(deps: BuildDeps) {
    this.deps = deps;
    this.sources = new SessionSourcesKeeper(undefined, undefined, deps.options.log);
  }

  /** Stops the worker thread, if one was started (the board closing). */
  async close(): Promise<void> {
    this.closed = true;
    await this.host?.close();
  }

  /** Whether the passes run in the worker: an explicit option wins, else config.json's `board_worker` (the clock is sent with each request, so a test's own `now` works in the worker too). */
  private useWorker(configured: boolean): boolean {
    return this.deps.options.worker ?? configured;
  }

  /** The worker thread when the passes run in one: on unless config.json's `board_worker` or the options say false. */
  private workerHost(useWorker: boolean): PassHost | null {
    if (!useWorker) {
      return null;
    }
    this.host ??= new PassHost(
      new URL('./worker.ts', import.meta.url),
      this.deps.options.buildLimitMs ?? BUILD_LIMIT_MS,
    );
    return this.host;
  }

  /** The story store the main thread reads from: none when a worker reads the stories (readStoryWire is about 76 ms of the main loop). */
  private mainStories(host: PassHost | null): StoryStore | null {
    return host ? null : this.deps.stories;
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
    // what lives in memory or needs a process is read here, on the main thread, before the stages run (session-sources.ts)
    const sourcesClock = new StageClock();
    const sessions = await this.sources.read({
      home: this.deps.home,
      nowMs,
      settings: settings.board,
      git: this.deps.looks.lookups,
      blank: this.blank,
      titles: this.titles,
      sourceOverride: this.deps.options.source,
    });
    sourcesClock.mark('sessionSources');
    await this.deps.options.beforeStages?.();
    let built: BuiltBoard;
    let facts: BuildFacts | undefined;
    let pass = 0;
    const stageTimes: StageTimes = [];
    let fillMs = 0;
    const host = this.workerHost(this.useWorker(settings.board.worker));
    for (;;) {
      pass++;
      const mainClock = new StageClock();
      facts = loadFacts(
        {
          ...this.deps,
          stories: this.mainStories(host),
          scanner: settings.board.worktrees ? this.deps.scanner : null,
          sessions,
        },
        facts,
      );
      mainClock.mark('loadFacts');
      stageTimes.push(...mainClock.times);
      const passFacts = facts;
      try {
        built = await this.runPass({
          nowMs,
          settings,
          facts: passFacts,
          host,
          again: pass > 1,
        });
      } catch (error) {
        // the reads the pass wrote down before it failed (a failed worker pass carries its own) are still done
        const kicks = [...passFacts.kicks, ...(error instanceof PassFailed ? error.kicks : [])];
        this.startKicks(kicks);
        throw error;
      }
      stageTimes.push(...built.times);
      // a git question with no kept answer is asked here (waiting for git, on the main thread) and the build runs again with it
      const { misses, wanted } = passFacts.git;
      if (!misses.length || pass >= MAX_PASSES) {
        // what the build's reads would have started (asking GitHub, a git look, the scan), done here on the main thread
        this.startKicks(passFacts.kicks);
        if (misses.length) {
          // out of passes: the board goes out as it is, and the answers are asked in the background for the next one
          this.deps.looks.fillLater(misses, wanted, nowMs);
        }
        break;
      }
      const filling = performance.now();
      await this.deps.looks.fill(misses, wanted, nowMs);
      fillMs += performance.now() - filling;
    }
    this.seen = built.seen;
    const took = performance.now() - started;
    this.lastBuild = { ms: Math.round(took), load: os.loadavg()[0] };
    this.logBuild(
      took,
      [...sourcesClock.times, ...sumStages(stageTimes), ['fill', Math.round(fillMs), 0]],
      pass,
    );
    this.listeningNow = { input: built.listening };
    // what the build learned goes to the keeper, which writes stored cards and never throws: nothing it does reaches the board
    try {
      this.deps.options.keeper?.apply(built.learned);
    } catch {
      /* the keeper logs its own failures */
    }
    this.columnProblems.set(built.data, built.columnProblems);
    return built.data;
  }

  /** Invariant (c) for a board this builder built (stages/column-check.ts); none for a board it did not. */
  columnProblemsOf(data: BoardData): string[] | undefined {
    return this.columnProblems.get(data);
  }

  /**
   * Starts the kicks without waiting for them (as many as fit in a 10 ms slice, at most 5, per loop turn); `idle()` still waits for the
   * drain. When it settles it logs the kicks' total main-thread time across slices (what the build's applyKicks stage used
   * to show) with the slowest kick, and any kick that threw; a closed builder starts no more.
   */
  private startKicks(kicks: Kick[]): void {
    const { review, looks, scanner, options } = this.deps;
    const targets = { review, looks, scanner, closed: () => this.closed };
    const drained = applyKicks(kicks, targets).then(
      ({ started, busyMs, slowest, errors }) => {
        // like the build line's stages, only over the 10 ms floor
        if (busyMs >= 10) {
          const slow = slowest ? `, slowest ${slowest.name} ${Math.round(slowest.ms)} ms` : '';
          options.log?.(
            `board kicks: applyKicks ${Math.round(busyMs)} ms busy, ${started} started${slow}`,
          );
        }
        for (const error of errors) {
          options.log?.(
            `board kick failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      () => undefined,
    );
    looks.track(drained);
  }

  /** One pass of the stages: in the worker thread when there is a host (the reads it wrote down come back and join the facts' own), else here. */
  private async runPass(pass: {
    nowMs: number;
    settings: ReturnType<typeof readSettings>;
    facts: BuildFacts;
    host: PassHost | null;
    again: boolean;
  }): Promise<BuiltBoard> {
    const { nowMs, settings, facts, host, again } = pass;
    const learn = !!this.deps.options.keeper;
    const request = {
      home: this.deps.home,
      nowMs,
      settings: settings.board,
      repos: settings.repos,
      learn,
    };
    if (!host) {
      return runStages({
        request,
        facts,
        seen: this.seen,
        listenerSessions: this.listenerSessions,
        builds: this.deps.builds,
        backlog: this.deps.backlog,
        liveness: this.liveness,
      });
    }
    const reply = await host.run({
      ...request,
      wire: facts.wire,
      again,
      seen: [...this.seen],
      listenerSessions: [...this.listenerSessions],
    });
    facts.kicks.push(...reply.kicks);
    facts.git.misses.push(...reply.misses);
    reply.wanted.forEach((branch) => facts.git.wanted.add(branch));
    this.liveness.adopt(new Map(reply.liveness));
    this.listenerSessions = new Map(reply.listenerSessions);
    return {
      data: reply.data,
      listening: reply.listening,
      learned: reply.learned,
      columnProblems: reply.columnProblems,
      // the stages ran on the worker's loop: a `_w` suffix keeps their busy time apart from the main thread's (each thread measures its own loop)
      times: reply.times.map(([stage, spent, busy]) => [`${stage}_w`, spent, busy]),
      seen: new Map(reply.seen),
    };
  }

  /** One line per build: where the time went (wall ms, and the part the event loop was busy, "busy": all code on the loop during the stage, other bridge work included, so an upper bound on what the stage blocks; the rest waited on git, gh or timers; a stage that ran in the worker has a `_w` suffix and its busy is the worker's own loop, not the bridge's) and the loop's stall since the last build (other requests waiting). */
  private logBuild(took: number, times: StageTimes, passes: number): void {
    const loop = takeLoopDelay();
    if (!this.deps.options.log) {
      return;
    }
    const stages = times
      .filter(([, spent]) => spent >= 10)
      .map(([stage, spent, blocked]) => `${stage} ${spent} (${blocked} busy)`)
      .join(', ');
    this.deps.options.log(
      `board build ${Math.round(took)} ms (${stages || 'no stage over 10 ms'}); event loop max ${loop.max} ms, p99 ${loop.p99} ms, p90 ${loop.p90} ms since the last build; load ${os.loadavg()[0].toFixed(2)}; ${passes} ${passes === 1 ? 'pass' : 'passes'}`,
    );
  }
}
