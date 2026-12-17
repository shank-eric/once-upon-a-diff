import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { MergeLander } from '@once-upon-a-diff/state/queues/backlog/landing/merged';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { onBackgroundChange } from '@once-upon-a-diff/adapters/change-signal';
import { runCommand } from '@once-upon-a-diff/adapters/os';
import type { PrWatcher } from './stages/pr-watcher.ts';
import { WorktreeScanner } from './worktrees/worktrees.ts';
import { Sessions } from './sessions/sessions.ts';
import { BoardActions } from './actions.ts';
import { BoardBuilder } from './build.ts';
import { BoardCache } from './cache.ts';
import type { BoardOptions } from './options.ts';
import { KeptLooks } from './kept-looks.ts';
import { SLOW_CAP, SpawnGate, gatedRunner } from './spawn-gate.ts';

/** What the Board hands its parts: the stores, the clock and the Board's own calls the parts need back. */
export interface WireInput {
  home: string;
  stories: StoryStore;
  review: PrWatcher;
  builds: Builds;
  options: BoardOptions;
  now(): Date;
  beforeBuild(): void;
  snapshot(): Promise<BoardData>;
}

export interface BoardParts {
  cache: BoardCache;
  looks: KeptLooks;
  stopBackground: () => void;
  backlog: BacklogStore;
  lander: MergeLander;
  sessions: Sessions;
  scanner: WorktreeScanner;
  builder: BoardBuilder;
  actions: BoardActions;
}

export function wireBoard(input: WireInput): BoardParts {
  const { home, stories, review, builds, options } = input;
  const cache = new BoardCache({
    build: (now) => builder.build(now),
    beforeBuild: input.beforeBuild,
    now: input.now,
    staleMs: () => options.staleMs ?? 0,
    limitMs: options.buildLimitMs,
    log: options.log,
  });
  const invalidate = () => cache.invalidate();
  const invalidateBackground = () => cache.invalidateBackground();
  const invalidateSoft = () => cache.invalidateSoft();
  // the looks', the scan's and the review watcher's quick git calls start through one gate, so a burst of them never stalls the loop in one tick
  const gate = options.spawnGate ?? new SpawnGate();
  // the slow calls (an ahead look's ls-remote, the scan's du, the review watcher's gh asks) have a small gate of their own: a quick look a build waits on never queues behind one
  const slowGate = options.slowGate ?? new SpawnGate(SLOW_CAP);
  const looks = new KeptLooks({
    home,
    options,
    gate,
    slowGate,
    invalidate: invalidateBackground,
    invalidateSoft,
  });
  // a background look in an adapter (iTerm's tabs, Larmor's lines) that found a change: the next poll must show it
  const stopBackground = onBackgroundChange(invalidateSoft);
  // the review watcher wrote a mark or approval (merged, head moved): a background change, so the last board is served while the rebuild runs
  review.onWrite = invalidateBackground;
  const backlog = new BacklogStore(home);
  const lander = new MergeLander(
    backlog,
    options.checkMerged ?? (async () => null),
    () => input.now().getTime(),
    { agents: () => readAgents(home).agents },
  );
  const sessions = new Sessions(
    home,
    stories,
    { snapshot: input.snapshot, listening: () => builder.listening(), invalidate },
    { typeLine: options.typeLine, source: options.source },
  );
  const scanner = new WorktreeScanner({
    home,
    dirs: () => readSettings(home).checkoutDirs,
    onChange: invalidateSoft,
    run: gatedRunner(gate, slowGate, options.worktreeRun ?? runCommand),
  });
  const builder = new BoardBuilder({
    home,
    stories,
    review,
    builds,
    options,
    backlog,
    scanner,
    looks,
  });
  const actions = new BoardActions({
    home,
    backlog,
    scanner,
    review,
    liveness: builder.liveness,
    now: input.now,
    invalidate,
  });
  return { cache, looks, stopBackground, backlog, lander, sessions, scanner, builder, actions };
}
