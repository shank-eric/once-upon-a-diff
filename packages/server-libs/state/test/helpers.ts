// what the tests that drive the agent registry share: the isolation env, an old claim row and the runs with a chosen time
import '@once-upon-a-diff/test-kit/env';
import { appendFileSync } from 'node:fs';
import { BacklogStore } from '../src/queues/backlog/index.ts';
import { implicitCards } from '../src/records/agents/implicit.ts';
import { readAgents } from '../src/records/agents/read.ts';
import { AgentRegistry } from '../src/records/agents/registry/index.ts';
import type { AgentKind, AgentResult } from '../src/records/agents/agent-types.ts';

/**
 * An old claim row stamped `stamp`. Nothing writes claim rows now (a card's runs say who works it, ADR-29), but the file still
 * holds them and the fold still reads them (a worktree default, someday off), so a test of that writes one by hand.
 */
export function claimAt(
  store: { file: string },
  id: string,
  agent: string,
  stamp: string,
  sid?: string,
  worktree?: string,
): void {
  appendFileSync(
    store.file,
    JSON.stringify({
      op: 'claim',
      id,
      agent,
      ...(sid ? { sid } : {}),
      ...(worktree ? { worktree } : {}),
      by: 'test',
      at: stamp,
    }) + '\n',
  );
}

/** One registered agent's run as a test sets it up: its start, then where it stands now and when it got there. */
export interface AgentRun {
  /** an `ic_` card named only by runs, with no stored card (the shape a home had before `card backfill`) */
  unstored?: boolean;
  sid: string;
  name: string;
  /** a finished helper sits in Done, a stopped or failed one in Waiting (agent-home.ts) */
  kind?: AgentKind;
  task?: string;
  model?: string;
  effort?: string;
  lane?: string;
  repo?: string;
  branch?: string;
  pr?: number;
  card?: string;
  cwd?: string;
  notes?: string;
  standing?: boolean;
  started: Date | string;
  /** a state event or a finish after the start, at `at` */
  now?: {
    state: 'waiting' | 'review' | 'plan' | 'fixing' | 'running' | 'done' | 'failed' | 'stopped';
    at: Date | string;
    outcome?: string;
    findings?: number;
    notes?: string;
    result?: AgentResult;
  };
  beat?: { n: number; of: number; step: string; note?: string; at: Date | string };
}

const identOf = (run: AgentRun) => ({
  kind: run.kind ?? 'helper',
  task: run.task || `${run.name}'s task`,
  model: run.model ?? null,
  effort: run.effort ?? null,
  lane: run.lane ?? null,
});

const placeOf = (run: AgentRun) => ({
  repo: run.repo ?? null,
  branch: run.branch ?? null,
  pr: run.pr ?? null,
  card: run.card ?? null,
  cwd: run.cwd ?? null,
});

function registerNow(
  registry: AgentRegistry,
  { sid, name }: AgentRun,
  now: NonNullable<AgentRun['now']>,
): void {
  const event = {
    sid,
    outcome: now.outcome ?? null,
    findings: now.findings ?? null,
    notes: now.notes ?? null,
    at: new Date(now.at),
  };
  if (now.state === 'done' || now.state === 'failed' || now.state === 'stopped') {
    registry.finish(name, { ...event, state: now.state, result: now.result });
  } else {
    registry.state(name, { ...event, state: now.state });
  }
}

/** Registers each run in `home`'s agent registry, in order (a second run of the same sid and name is a rerun). */
export function registerRuns(home: string, ...runs: AgentRun[]): AgentRegistry {
  const registry = new AgentRegistry(home);
  for (const run of runs) {
    const { sid, name } = run;
    registry.start({
      sid,
      name,
      ...identOf(run),
      ...placeOf(run),
      notes: run.notes ?? null,
      standing: run.standing,
      at: new Date(run.started),
    });
    if (run.beat) {
      registry.beat(name, { ...run.beat, sid, at: new Date(run.beat.at) });
    }
    if (run.now) {
      registerNow(registry, run, run.now);
    }
  }
  storeRunCards(home, new Set(runs.filter((run) => run.unstored).map((run) => run.card as string)));
  return registry;
}

/**
 * Stores an `agent` card for each `ic_` card the ledger's runs name that is not stored yet, as `agent start` writes it (the board
 * joins a run to its card by the stored card): the first run's task is the title, its repo the card's, and the latest branch any
 * run named is the card's, and an author or storyteller run attaches it to that repo and branch, as `agent start` does. A test that registers runs another way than `registerRuns` calls it before it builds a board.
 */
export function storeRunCards(home: string, skip: ReadonlySet<string> = new Set()): void {
  const store = new BacklogStore(home);
  for (const card of implicitCards(readAgents(home).agents).filter((one) => !skip.has(one.id))) {
    const found = store.items().find((one) => one.id === card.id);
    if (!found) {
      store.add({
        id: card.id,
        title: card.title,
        repo: card.repo,
        branch: card.branch,
        source: 'agent',
      });
    } else if (card.branch && !found.branch) {
      store.link(card.id, { branch: card.branch });
    }
    const writes = card.runs.some((run) => run.kind === 'author' || run.kind === 'storyteller');
    if (writes && card.repo && card.branch) {
      store.attach(card.id, { repo: card.repo, branch: card.branch });
    }
  }
}
