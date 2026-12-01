/**
 * One pass of the board build as a message: what the main thread sends a worker (`PassRequest`: the clock, the settings, the
 * plain facts and what the build remembers between builds), and what it gets back (`PassReply`: the board, the kicks the reads
 * wrote down, the git questions that had no answer, and the memory as the pass left it). `PassRunner` is the worker's side; it
 * holds what a worker keeps between passes (the backlog store, the builds file and the liveness answers).
 */
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import type { RepoSettings } from '@once-upon-a-diff/foundation/settings';
import { factsFromWire, type BuildFacts, type FactsWire, type Kick } from '../facts.ts';
import type { GitMiss } from '../kept-looks.ts';
import type { ListeningInput } from '../sessions/listening.ts';
import { buildBoard, type BuiltBoard } from '../stages/index.ts';
import type { SeenSession } from '../stages/sessions.ts';
import type { StageTimes } from '../stages/clock.ts';
import type { BuildContext } from '../stages/types.ts';

/** What the main thread asks of the worker: one build pass. */
export interface PassRequest {
  id: number;
  home: string;
  nowMs: number;
  settings: BuildContext['settings'];
  repos: Record<string, RepoSettings>;
  wire: FactsWire;
  seen: [string, SeenSession][];
  listenerSessions: [string, string][];
  learn: boolean;
}

/** What the worker answers. */
export interface PassReply {
  data: BoardData;
  listening: ListeningInput;
  learned: LearnedCards;
  times: StageTimes;
  kicks: Kick[];
  misses: GitMiss[];
  wanted: string[];
  seen: [string, SeenSession][];
  listenerSessions: [string, string][];
  /** the liveness answer of the pass (`SubagentLiveness.lastAnswer`), for the main thread's Finish */
  liveness: [string, number][];
}

/** A message from the worker: a reply or the failure that took its place. */
export type PassMessage =
  | { id: number; ok: true; reply: PassReply }
  | { id: number; ok: false; error: string; kicks: Kick[] };

/** A thrown value as the text a failed pass reports: the stack when it has one. */
export function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

/** A pass that failed: the reads it had written down (`kicks`) still have to be done on the main thread. */
export class PassFailed extends Error {
  readonly kicks: Kick[];

  constructor(message: string, kicks: Kick[]) {
    super(message);
    this.kicks = kicks;
  }
}

/** One pass of the stages over a request's parts: the one place the build's context is made, for the main thread's own pass and the worker's. */
export function runStages(pass: {
  request: Omit<PassRequest, 'id' | 'wire' | 'seen' | 'listenerSessions'>;
  facts: BuildFacts;
  seen: Map<string, SeenSession>;
  listenerSessions: Map<string, string>;
  builds: Builds;
  backlog: BacklogStore;
  liveness: SubagentLiveness;
}): Promise<BuiltBoard> {
  const { request, facts } = pass;
  return buildBoard(
    {
      home: request.home,
      now: new Date(request.nowMs),
      nowMs: request.nowMs,
      settings: request.settings,
      repos: request.repos,
      facts,
      builds: pass.builds,
    },
    {
      seen: pass.seen,
      liveness: pass.liveness,
      listenerSessions: pass.listenerSessions,
      backlog: pass.backlog,
      learn: request.learn,
    },
  );
}

/** The worker's side: runs one pass over what the request carries, and keeps the stores between passes. */
export class PassRunner {
  private home: string | null = null;

  private backlog: BacklogStore | null = null;

  private builds: Builds | null = null;

  private liveness = new SubagentLiveness();

  async run(request: PassRequest): Promise<PassReply> {
    if (this.home !== request.home || !this.backlog || !this.builds) {
      this.home = request.home;
      this.backlog = new BacklogStore(request.home);
      this.builds = new Builds(request.home);
    }
    // reading the settings sets what lives in this thread's modules (the repo aliases), as it did on the main thread
    readSettings(request.home);
    const facts = factsFromWire(request.wire);
    const listenerSessions = new Map(request.listenerSessions);
    let built: BuiltBoard;
    try {
      built = await runStages({
        request,
        facts,
        seen: new Map(request.seen),
        listenerSessions,
        builds: this.builds,
        backlog: this.backlog,
        liveness: this.liveness,
      });
    } catch (error) {
      throw new PassFailed(errorText(error), facts.kicks);
    }
    return {
      data: built.data,
      listening: built.listening,
      learned: built.learned,
      times: built.times,
      kicks: facts.kicks,
      misses: facts.git.misses,
      wanted: [...facts.git.wanted],
      seen: [...built.seen],
      listenerSessions: [...listenerSessions],
      liveness: [...this.liveness.lastAnswer()],
    };
  }
}
