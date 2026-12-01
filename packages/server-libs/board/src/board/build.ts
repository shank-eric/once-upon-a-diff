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
import { StageClock, type StageTimes } from '../stages/clock.ts';
import { applyKicks, loadFacts, type BuildFacts } from '../facts.ts';
import { loadSessionSources } from '../sessions/session-sources.ts';
import { takeLoopDelay } from '../loop-delay.ts';
import type { BoardOptions } from './options.ts';
import type { KeptLooks } from '../kept-looks.ts';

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
    // what lives in memory or needs a process is read here, on the main thread, before the stages run (session-sources.ts)
    const sourcesClock = new StageClock();
    const sessions = await loadSessionSources({
      home: this.deps.home,
      nowMs,
      settings: settings.board,
      git: this.deps.looks.lookups,
      blank: this.blank,
      titles: this.titles,
      sourceOverride: this.deps.options.source,
    });
    sourcesClock.mark('sessionSources');
    let built: Awaited<ReturnType<typeof buildBoard>>;
    let facts: BuildFacts | undefined;
    let pass = 0;
    const stageTimes: StageTimes = [];
    let fillMs = 0;
    for (;;) {
      pass++;
      facts = loadFacts(
        {
          ...this.deps,
          scanner: settings.board.worktrees ? this.deps.scanner : null,
          sessions,
        },
        facts,
      );
      const passFacts = facts;
      const ctx: BuildContext = {
        home: this.deps.home,
        now,
        nowMs,
        settings: settings.board,
        repos: settings.repos,
        facts: passFacts,
        builds: this.deps.builds,
      };
      try {
        built = await buildBoard(ctx, {
          seen: this.seen,
          liveness: this.liveness,
          listenerSessions: this.listenerSessions,
          backlog: this.deps.backlog,
          learn: !!this.deps.options.keeper,
        });
      } catch (error) {
        applyKicks(passFacts.kicks, this.deps.review, this.deps.looks, this.deps.scanner);
        throw error;
      }
      stageTimes.push(...built.times);
      // a git question with no kept answer is asked here (waiting for git, on the main thread) and the build runs again with it
      const { misses, wanted } = passFacts.git;
      if (!misses.length || pass >= MAX_PASSES) {
        // what the build's reads would have started (asking GitHub, a git look, the scan), done here on the main thread
        applyKicks(passFacts.kicks, this.deps.review, this.deps.looks, this.deps.scanner);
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
    return built.data;
  }

  /** One line per build: where the time went (wall ms, and the part the event loop was busy, "busy": all code on the loop during the stage, other bridge work included, so an upper bound on what the stage blocks; the rest waited on git, gh or timers) and the loop's stall since the last build (other requests waiting). */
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
