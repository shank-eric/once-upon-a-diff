/**
 * One pass of the board build as a message: what the main thread sends a worker (`PassRequest`: the clock, the settings, the
 * plain facts and what the build remembers between builds), and what it gets back (`PassReply`: the board, the kicks the reads
 * wrote down, the git questions that had no answer, and the memory as the pass left it). `PassRunner` is the worker's side; it
 * holds what a worker keeps between passes (the backlog store, the builds file and the liveness answers).
 */
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { repoOfCheckoutAsync } from '@once-upon-a-diff/foundation/repos';
import { pathExists } from '@once-upon-a-diff/adapters/stores/fs/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import type { RepoSettings } from '@once-upon-a-diff/foundation/settings';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import {
  factsFromWire,
  readStoryWire,
  refreshedStoryWire,
  type BuildFacts,
  type FactsWire,
  type Kick,
  type StoryWire,
} from './facts.ts';
import type { GitMiss } from './kept-looks.ts';
import type { ListeningInput } from './sessions/listening.ts';
import { buildBoard, type BuiltBoard } from './stages/index.ts';
import type { SeenSession } from './stages/sessions.ts';
import { StageClock, type StageTimes } from './stages/clock.ts';
import { SpawnGate } from './spawn-gate.ts';
import type { BuildContext } from './stages/types.ts';

/** What the main thread asks of the worker: one build pass. */
export interface PassRequest {
  id: number;
  home: string;
  nowMs: number;
  settings: BuildContext['settings'];
  repos: Record<string, RepoSettings>;
  wire: FactsWire;
  /** a later pass of the same build: the worker asks again for the repos it did not know, instead of reading the stories again */
  again?: boolean;
  seen: [string, SeenSession][];
  listenerSessions: [string, string][];
  learn: boolean;
}

/** What the worker answers. */
export interface PassReply {
  data: BoardData;
  listening: ListeningInput;
  learned: LearnedCards;
  columnProblems: string[];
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

  /** the stories the last pass read, for the next pass of the same build */
  private stories: StoryWire | null = null;

  /** starts the repo looks' git calls a few at a time, as the main thread's looks do */
  private gate = new SpawnGate();

  /**
   * The stories of the pass: the wire's own, else read here from the home. This thread's repo cache starts empty, so a checkout
   * whose repo the config file does not settle is asked of git here (off the main loop) before the build, as main's start-up warm did.
   * Only a checkout whose folder is still there is asked (a gone one never answers), a few at a time through the gate; the
   * read and the looks are marked on `clock`.
   */
  private async storiesOf(request: PassRequest, clock: StageClock): Promise<StoryWire> {
    if (request.wire.stories) {
      return request.wire.stories;
    }
    let wire =
      request.again && this.stories
        ? refreshedStoryWire(this.stories)
        : readStoryWire(new StoryStore({ home: request.home }));
    clock.mark('readStories');
    const unknown = [...wire.repos]
      .filter(([checkout, repo]) => repo === null && pathExists(checkout))
      .map(([checkout]) => checkout);
    if (unknown.length) {
      await Promise.all(
        unknown.map((checkout) => this.gate.run(() => repoOfCheckoutAsync(checkout))),
      );
      wire = refreshedStoryWire(wire);
    }
    clock.mark('repoLooks');
    this.stories = wire;
    return wire;
  }

  async run(request: PassRequest): Promise<PassReply> {
    if (this.home !== request.home || !this.backlog || !this.builds) {
      this.home = request.home;
      this.backlog = new BacklogStore(request.home);
      this.builds = new Builds(request.home);
    }
    // reading the settings sets what lives in this thread's modules (the repo aliases), as it did on the main thread
    readSettings(request.home);
    const clock = new StageClock();
    const facts = factsFromWire({ ...request.wire, stories: await this.storiesOf(request, clock) });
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
      columnProblems: built.columnProblems,
      times: [...clock.times, ...built.times],
      kicks: facts.kicks,
      misses: facts.git.misses,
      wanted: [...facts.git.wanted],
      seen: [...built.seen],
      listenerSessions: [...listenerSessions],
      liveness: [...this.liveness.lastAnswer()],
    };
  }
}
