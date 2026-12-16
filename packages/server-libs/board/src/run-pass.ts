import type { readSettings } from '@once-upon-a-diff/foundation/settings';
import type { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { BuiltBoard } from './stages/index.ts';
import type { SeenSession } from './stages/sessions.ts';
import { runStages } from './pass.ts';
import type { PassHost } from './worker-host.ts';
import type { BuildFacts } from './facts.ts';

export interface PassWorld {
  home: string;
  builds: Builds;
  backlog: BacklogStore;
  learn: boolean;
  seen: Map<string, SeenSession>;
  listenerSessions: Map<string, string>;
  liveness: SubagentLiveness;
}

export interface PassInput {
  nowMs: number;
  settings: ReturnType<typeof readSettings>;
  facts: BuildFacts;
  host: PassHost | null;
  again: boolean;
}

/** One pass of the stages: in the worker thread when there is a host (the reads it wrote down come back and join the facts' own), else here. */
export async function runPass(
  world: PassWorld,
  pass: PassInput,
): Promise<{ built: BuiltBoard; listenerSessions: Map<string, string> }> {
  const { nowMs, settings, facts, host, again } = pass;
  const request = {
    home: world.home,
    nowMs,
    settings: settings.board,
    repos: settings.repos,
    learn: world.learn,
  };
  if (!host) {
    const built = await runStages({
      request,
      facts,
      seen: world.seen,
      listenerSessions: world.listenerSessions,
      builds: world.builds,
      backlog: world.backlog,
      liveness: world.liveness,
    });
    return { built, listenerSessions: world.listenerSessions };
  }
  const reply = await host.run({
    ...request,
    wire: facts.wire,
    again,
    seen: [...world.seen],
    listenerSessions: [...world.listenerSessions],
  });
  facts.kicks.push(...reply.kicks);
  facts.git.misses.push(...reply.misses);
  reply.wanted.forEach((branch) => facts.git.wanted.add(branch));
  world.liveness.adopt(new Map(reply.liveness));
  const built: BuiltBoard = {
    data: reply.data,
    listening: reply.listening,
    learned: reply.learned,
    columnProblems: reply.columnProblems,
    // the stages ran on the worker's loop: a `_w` suffix keeps their busy time apart from the main thread's (each thread measures its own loop)
    times: reply.times.map(([stage, spent, busy]) => [`${stage}_w`, spent, busy]),
    seen: new Map(reply.seen),
  };
  return { built, listenerSessions: new Map(reply.listenerSessions) };
}
